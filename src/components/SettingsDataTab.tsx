import { useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { save } from "@tauri-apps/plugin-dialog";
import {
  CheckCircle2,
  Download,
  FileJson,
  FileSpreadsheet,
  Loader2,
  RotateCcw,
  Upload,
  AlertCircle,
} from "lucide-react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { Tooltip } from "@/components/ui/tooltip";
import {
  downloadFile,
  exportLibraryToCSV,
  exportLibraryToJSON,
  parseLetterboxdCSV,
  type ParsedLetterboxdFile,
} from "@/lib/letterboxd";
import {
  parseMusubiEntriesFile,
  parseMusubiFile,
  parseMusubiListsFile,
  type ParsedMusubiEntriesFile,
  type ParsedMusubiFile,
  type ParsedMusubiListsFile,
} from "@/lib/musubi";
import { parseTraktFile, type ParsedTraktFile } from "@/lib/trakt";
import { LetterboxdImportPlan } from "@/components/settings/LetterboxdImportPlan";
import type { MediaItem, PlannedPriority, Tier, TrackStatus } from "@/types";

type ExportScope = "all" | "movie" | "tv";
type ImportPlatform = "musubi" | "letterboxd" | "trakt";
type MusubiImportKind = "library" | "lists" | "entries";
type ImportDestination = "completed" | "want_to_watch";
const IS_DEV = import.meta.env.DEV;

type ImportResultSummary = {
  imported: number;
  skipped: number;
  failed: number;
  episodesImported: number;
  errors: string[];
};

interface SettingsDataTabProps {
  onNotify?: (msg: string) => void;
}

function pickBestTmdbMatch(
  candidates: Awaited<ReturnType<typeof api.searchTmdb>>,
  year?: number
) {
  if (candidates.length === 0) return null;
  if (year) {
    const exact = candidates.find((c) => c.year === year);
    if (exact) return exact;
    const close = candidates.find(
      (c) => c.year !== null && Math.abs(c.year - year) <= 1
    );
    if (close) return close;
  }
  return candidates[0];
}

const IMPORT_CONCURRENCY = 6;

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>
) {
  if (items.length === 0) return;
  let nextIndex = 0;
  const workerCount = Math.min(concurrency, items.length);
  const runners = Array.from({ length: workerCount }, async () => {
    while (true) {
      const currentIndex = nextIndex++;
      if (currentIndex >= items.length) break;
      await worker(items[currentIndex]);
    }
  });
  await Promise.all(runners);
}

function buildLetterboxdFallbackId(item: {
  title: string;
  year?: number;
  uri?: string;
}): string {
  if (item.uri) {
    const cleaned = item.uri.trim().replace(/^https?:\/\//i, "");
    if (cleaned) return `letterboxd:${cleaned}`;
  }
  const slug = item.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `letterboxd:${slug || "item"}:${item.year ?? ""}`;
}

function mapMediaItemToExportShape(item: MediaItem) {
  return {
    title: item.title,
    mediaId: item.external_id ?? item.tmdb_id,
    tmdbId: item.tmdb_id,
    mediaType: item.media_type,
    status: item.track_status ?? "none",
    wantToWatch: Boolean(item.want_to_watch),
    plannedPriority: item.planned_priority,
    tier: item.tier,
    releaseDate: item.year ? String(item.year) : undefined,
    voteAverage: item.rating,
    genres: item.genres,
    posterPath: item.poster_local_path,
    backdropPath: item.backdrop_local_path,
    addedAt: item.added_at,
    completedAt: item.completed_at,
    updatedAt: item.updated_at,
  };
}

export function SettingsDataTab({ onNotify }: SettingsDataTabProps) {
  const queryClient = useQueryClient();
  const [ignoredBusy, setIgnoredBusy] = useState<string | null>(null);
  const { data: ignoredPaths = [], isLoading: ignoredLoading } = useQuery({
    queryKey: ["ignored-paths"],
    queryFn: () => api.listIgnoredPaths(),
  });

  async function handleUnignore(filePath: string) {
    setIgnoredBusy(filePath);
    try {
      await api.unignorePath(filePath);
      await queryClient.invalidateQueries({ queryKey: ["ignored-paths"] });
      onNotify?.("Shown in library - run Scan Library to add it back");
    } catch (err) {
      onNotify?.(
        `Show in library failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setIgnoredBusy(null);
    }
  }

  async function handleUnignoreAll() {
    setIgnoredBusy("*");
    try {
      const count = await api.unignoreAllPaths();
      await queryClient.invalidateQueries({ queryKey: ["ignored-paths"] });
      onNotify?.(
        `Shown ${count} file${count === 1 ? "" : "s"} in library - run Scan Library to add them back`,
      );
    } catch (err) {
      onNotify?.(
        `Show all failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setIgnoredBusy(null);
    }
  }
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Export state
  const [exportScope, setExportScope] = useState<ExportScope>("all");
  const [exportingFormat, setExportingFormat] = useState<"json" | "csv" | null>(
    null
  );

  // Import state
  const [platform, setPlatform] = useState<ImportPlatform>(
    IS_DEV ? "musubi" : "letterboxd"
  );
  const [musubiKind, setMusubiKind] = useState<MusubiImportKind>("library");
  const [destination, setDestination] = useState<ImportDestination>("completed");
  const [skipExisting, setSkipExisting] = useState(true);
  const [targetListOption, setTargetListOption] = useState<string>("none"); // "none" | "new" | `${listId}`
  const [newListName, setNewListName] = useState("");
  const [newListMode, setNewListMode] = useState<"standard" | "ranked">("standard");
  const [fileName, setFileName] = useState<string>("");

  const { data: customLists = [] } = useQuery({
    queryKey: ["custom-lists"],
    queryFn: () => api.listCustomLists(),
  });
  const [parseError, setParseError] = useState<string | null>(null);

  const [musubiParsed, setMusubiParsed] = useState<ParsedMusubiFile | null>(null);
  const [musubiListsParsed, setMusubiListsParsed] =
    useState<ParsedMusubiListsFile | null>(null);
  const [musubiEntriesParsed, setMusubiEntriesParsed] =
    useState<ParsedMusubiEntriesFile | null>(null);
  const [letterboxdParsed, setLetterboxdParsed] =
    useState<ParsedLetterboxdFile | null>(null);
  const [traktParsed, setTraktParsed] = useState<ParsedTraktFile | null>(null);

  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState<{
    current: number;
    total: number;
    label: string;
  } | null>(null);
  const [result, setResult] = useState<ImportResultSummary | null>(null);

  const resetImportState = () => {
    setFileName("");
    setParseError(null);
    setMusubiParsed(null);
    setMusubiListsParsed(null);
    setMusubiEntriesParsed(null);
    setLetterboxdParsed(null);
    setTraktParsed(null);
    setProgress(null);
    setResult(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  const handlePlatformChange = (next: ImportPlatform) => {
    if (importing) return;
    setPlatform(next);
    resetImportState();
  };

  const handleExport = async (format: "json" | "csv") => {
    setExportingFormat(format);
    try {
      const items = await api.listMedia({ sort_by: "added_desc" });
      const filtered =
        exportScope === "all"
          ? items
          : items.filter((item) => item.media_type === exportScope);

      if (filtered.length === 0) {
        onNotify?.("No titles in library to export for the selected scope");
        return;
      }

      const mapped = filtered.map(mapMediaItemToExportShape);
      const content =
        format === "json"
          ? exportLibraryToJSON(mapped)
          : exportLibraryToCSV(mapped);
      const today = new Date().toISOString().split("T")[0];
      const baseName = `library_export_${today}`;

      try {
        const chosenPath = await save({
          defaultPath: `${baseName}.${format}`,
          filters: [
            {
              name: format === "json" ? "JSON" : "CSV",
              extensions: [format],
            },
          ],
        });
        if (!chosenPath) return;
        await api.saveTextFile(chosenPath, content);
        onNotify?.(
          `Exported ${filtered.length} title${filtered.length === 1 ? "" : "s"} to ${format.toUpperCase()}`
        );
      } catch {
        downloadFile(
          content,
          `${baseName}.${format}`,
          format === "json" ? "application/json" : "text/csv;charset=utf-8;"
        );
        onNotify?.(
          `Exported ${filtered.length} title${filtered.length === 1 ? "" : "s"} to ${format.toUpperCase()}`
        );
      }
    } catch (err) {
      onNotify?.(
        `Export failed: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setExportingFormat(null);
    }
  };

  const handleFileSelected = async (
    event: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = event.target.files?.[0];
    if (!file) return;

    setFileName(file.name);
    setParseError(null);
    setResult(null);
    setMusubiParsed(null);
    setMusubiListsParsed(null);
    setMusubiEntriesParsed(null);
    setLetterboxdParsed(null);
    setTraktParsed(null);

    try {
      const content = await file.text();
      if (platform === "musubi") {
        if (musubiKind === "lists") {
          setMusubiListsParsed(parseMusubiListsFile(content, file.name));
        } else if (musubiKind === "entries") {
          setMusubiEntriesParsed(parseMusubiEntriesFile(content, file.name));
        } else {
          setMusubiParsed(parseMusubiFile(content, file.name));
        }
      } else if (platform === "letterboxd") {
        const parsed = parseLetterboxdCSV(content);
        setLetterboxdParsed(parsed);
      } else {
        const parsed = parseTraktFile(content);
        setTraktParsed(parsed);
      }
    } catch (err) {
      setParseError(err instanceof Error ? err.message : String(err));
    }
  };

  const previewSummary = useMemo(() => {
    if (platform === "musubi" && musubiKind === "library" && musubiParsed) {
      const movies = musubiParsed.byMediaType.movie ?? 0;
      const shows = musubiParsed.byMediaType.tv ?? 0;
      const unsupported =
        (musubiParsed.byMediaType.book ?? 0) +
        (musubiParsed.byMediaType.game ?? 0);
      return {
        totalImportable: movies + shows,
        lines: [
          `${movies} Movie${movies === 1 ? "" : "s"}`,
          `${shows} Show${shows === 1 ? "" : "s"}`,
          `${musubiParsed.ratedCount} Rated`,
          ...(unsupported > 0
            ? [`${unsupported} Book/Game item${unsupported === 1 ? "" : "s"} skipped`]
            : []),
        ],
      };
    }

    if (platform === "musubi" && musubiKind === "lists" && musubiListsParsed) {
      const listCount = musubiListsParsed.lists.length;
      const mediaCount = musubiListsParsed.lists.reduce(
        (acc, l) =>
          acc +
          l.items.filter((i) => i.mediaType === "movie" || i.mediaType === "tv")
            .length,
        0
      );
      const artistCount = musubiListsParsed.lists.reduce(
        (acc, l) => acc + l.items.filter((i) => i.mediaType === "person").length,
        0
      );
      return {
        totalImportable: mediaCount + artistCount,
        lines: [
          `${listCount} List${listCount === 1 ? "" : "s"}`,
          ...(mediaCount > 0
            ? [`${mediaCount} Movie/Show item${mediaCount === 1 ? "" : "s"}`]
            : []),
          ...(artistCount > 0
            ? [`${artistCount} Artist${artistCount === 1 ? "" : "s"}`]
            : []),
          ...(musubiListsParsed.skippedTemplateLists > 0
            ? [
                `${musubiListsParsed.skippedTemplateLists} Template list${
                  musubiListsParsed.skippedTemplateLists === 1 ? "" : "s"
                } skipped`,
              ]
            : []),
        ],
      };
    }

    if (platform === "musubi" && musubiKind === "entries" && musubiEntriesParsed) {
      const supportedCount = musubiEntriesParsed.entries.filter(
        (e) => e.mediaType === "movie" || e.mediaType === "tv"
      ).length;
      const reviewCount = musubiEntriesParsed.entries.filter((e) => e.isReview).length;
      return {
        totalImportable: supportedCount,
        lines: [
          `${supportedCount} Entry/Diary row${supportedCount === 1 ? "" : "s"}`,
          ...(reviewCount > 0 ? [`${reviewCount} Review${reviewCount === 1 ? "" : "s"}`] : []),
        ],
      };
    }

    if (platform === "letterboxd" && letterboxdParsed) {
      const movies = letterboxdParsed.items.length;
      const rated = letterboxdParsed.items.filter((i) => i.tier).length;
      return {
        totalImportable: movies,
        lines: [
          `${movies} Movie${movies === 1 ? "" : "s"}`,
          `${rated} Rated`,
        ],
      };
    }

    if (platform === "trakt" && traktParsed) {
      const movies = traktParsed.movies.length;
      const shows = traktParsed.shows.length;
      const episodes = traktParsed.shows.reduce(
        (acc, s) => acc + s.episodes.length,
        0
      );
      return {
        totalImportable: movies + shows,
        lines: [
          `${movies} Movie${movies === 1 ? "" : "s"}`,
          `${shows} Show${shows === 1 ? "" : "s"}`,
          ...(episodes > 0 ? [`${episodes} Watched Episodes`] : []),
        ],
      };
    }

    return null;
  }, [
    platform,
    musubiKind,
    musubiParsed,
    musubiListsParsed,
    musubiEntriesParsed,
    letterboxdParsed,
    traktParsed,
  ]);

  const handleRunImport = async () => {
    if (importing) return;
    setImporting(true);
    setResult(null);

    let imported = 0;
    let skipped = 0;
    let failed = 0;
    let episodesImported = 0;
    const importedMediaIds: number[] = [];
    const errors: string[] = [];

    try {
      if (platform === "musubi" && musubiKind === "library" && musubiParsed) {
        const supported = musubiParsed.items.filter(
          (item) => item.mediaType === "movie" || item.mediaType === "tv"
        );
        const total = supported.length;
        let completed = 0;

        await runWithConcurrency(supported, IMPORT_CONCURRENCY, async (item) => {
          try {
            const rawId = item.tmdbId ?? item.mediaId;
            let tmdbId: number | undefined =
              typeof rawId === "number" && Number.isFinite(rawId)
                ? rawId
                : typeof rawId === "string" && /^\d+$/.test(rawId.trim())
                  ? parseInt(rawId.trim(), 10)
                  : undefined;

            let customExternalId =
              !tmdbId && typeof rawId === "string" && rawId.trim().length > 0
                ? rawId.trim()
                : null;

            if (!tmdbId && !customExternalId) {
              const candidates = await api.searchMetadataCandidates(
                item.title,
                item.mediaType as "movie" | "tv",
                item.year ?? null
              );
              const best =
                (item.year != null
                  ? candidates.find((c) => c.year === item.year)
                  : undefined) ?? candidates[0];
              tmdbId = best?.tmdb_id ?? undefined;
              if (!tmdbId && best?.imdb_id) {
                customExternalId = best.imdb_id;
              }
            }

            if (!tmdbId && !customExternalId) {
              failed++;
              errors.push(`No metadata match: ${item.title}`);
              return;
            }

            const status: TrackStatus | null =
              item.status === "none" ? null : (item.status as TrackStatus);
            const [mediaItemId, didUpdate] = await api.importTrackerItem({
              tmdbId: tmdbId ?? null,
              externalId: customExternalId,
              mediaType: item.mediaType as "movie" | "tv",
              title: item.title,
              year: item.year ?? null,
              status,
              wantToWatch: item.wantToWatch,
              plannedPriority: (item.plannedPriority ?? null) as PlannedPriority | null,
              tier: (item.tier ?? null) as Tier | null,
              addedAt:
                item.addedAt != null
                  ? new Date(item.addedAt).toISOString()
                  : null,
              completedAt:
                item.completedAt != null
                  ? new Date(item.completedAt).toISOString()
                  : null,
              skipExisting,
            });

            if (mediaItemId > 0) importedMediaIds.push(mediaItemId);
            if (didUpdate) imported++;
            else skipped++;
          } catch (err) {
            failed++;
            errors.push(
              `${item.title}: ${err instanceof Error ? err.message : String(err)}`
            );
          } finally {
            completed++;
            setProgress({ current: completed, total, label: item.title });
          }
        });
      } else if (platform === "musubi" && musubiKind === "lists" && musubiListsParsed) {
        const total = musubiListsParsed.lists.reduce((acc, l) => {
          if (l.listType === "person") {
            return acc + l.items.filter((i) => i.mediaType === "person").length;
          }
          return (
            acc +
            l.items.filter((i) => i.mediaType === "movie" || i.mediaType === "tv")
              .length
          );
        }, 0);
        let completed = 0;
        setProgress({ current: 0, total, label: "Creating lists..." });

        for (const bundle of musubiListsParsed.lists) {
          try {
          if (bundle.listType === "person") {
            const artists = bundle.items.filter((i) => i.mediaType === "person");
            if (artists.length === 0) continue;

            const createdList = await api.createCustomList({
              name: bundle.name,
              description: bundle.description ?? null,
              listMode: bundle.listMode === "ranked" ? "ranked" : "standard",
              listType: "person",
            });

            const peoplePayload = artists.map((a, idx) => {
              const rawId = a.tmdbId ?? a.mediaId;
              const tmdbPersonId =
                typeof rawId === "number" && Number.isFinite(rawId)
                  ? rawId
                  : typeof rawId === "string" && /^\d+$/.test(rawId.trim())
                    ? parseInt(rawId.trim(), 10)
                    : null;
              const profileUrl = a.posterPath
                ? a.posterPath.startsWith("http")
                  ? a.posterPath
                  : `https://image.tmdb.org/t/p/w500${a.posterPath}`
                : null;
              return {
                tmdb_person_id: tmdbPersonId,
                name: a.title,
                department: a.department ?? null,
                known_for: a.knownFor ?? null,
                profile_url: profileUrl,
                notes: a.notes ?? null,
                tier: (a.tier ?? null) as Tier | null,
                sort_order: Number.isFinite(a.position) ? a.position - 1 : idx,
              };
            });

            const added = await api.addPeopleToList(createdList.id, peoplePayload);
            imported += added;
            completed += artists.length;
            setProgress({ current: completed, total, label: bundle.name });
            continue;
          }

          const supported = bundle.items.filter(
            (i) => i.mediaType === "movie" || i.mediaType === "tv"
          );
          if (supported.length === 0) continue;

          const createdList = await api.createCustomList({
            name: bundle.name,
            description: bundle.description ?? null,
            listMode: bundle.listMode === "ranked" ? "ranked" : "standard",
            listType: "media",
          });

          const listPayloads: Array<{
            media_item_id: number;
            notes?: string | null;
            tier?: Tier | null;
            sort_order: number;
          }> = [];

          await runWithConcurrency(supported, IMPORT_CONCURRENCY, async (item) => {
            try {
              const rawId = item.tmdbId ?? item.mediaId;
              let tmdbId: number | undefined =
                typeof rawId === "number" && Number.isFinite(rawId)
                  ? rawId
                  : typeof rawId === "string" && /^\d+$/.test(rawId.trim())
                    ? parseInt(rawId.trim(), 10)
                    : undefined;

              let externalId: string | null =
                typeof rawId === "string" && rawId.trim().startsWith("tt")
                  ? rawId.trim()
                  : null;

              if (!tmdbId && !externalId) {
                const candidates = await api.searchMetadataCandidates(
                  item.title,
                  item.mediaType as "movie" | "tv",
                  item.year ?? null
                );
                const best =
                  (item.year != null
                    ? candidates.find((c) => c.year === item.year)
                    : undefined) ?? candidates[0];
                tmdbId = best?.tmdb_id ?? undefined;
                if (!tmdbId && best?.imdb_id) {
                  externalId = best.imdb_id;
                }
              }

              if (!tmdbId && !externalId) {
                failed++;
                errors.push(`No metadata match: ${item.title}`);
                return;
              }

              const [mediaItemId] = await api.importTrackerItem({
                tmdbId: tmdbId ?? null,
                externalId,
                mediaType: item.mediaType as "movie" | "tv",
                title: item.title,
                year: item.year ?? null,
                status: null,
                wantToWatch: false,
                skipExisting: true,
              });

              if (mediaItemId > 0) {
                listPayloads.push({
                  media_item_id: mediaItemId,
                  notes: item.notes ?? null,
                  tier: (item.tier ?? null) as Tier | null,
                  sort_order: item.position - 1,
                });
                imported++;
              }
            } catch (err) {
              failed++;
              errors.push(
                `${item.title}: ${err instanceof Error ? err.message : String(err)}`
              );
            } finally {
              completed++;
              setProgress({ current: completed, total, label: `${bundle.name}: ${item.title}` });
            }
          });

          if (listPayloads.length > 0) {
            listPayloads.sort((a, b) => a.sort_order - b.sort_order);
            await api.addItemsToList(createdList.id, listPayloads);
          }
          } catch (err) {
            failed++;
            errors.push(
              `List "${bundle.name}": ${err instanceof Error ? err.message : String(err)}`
            );
          }
        }

        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["custom-lists"] }),
          queryClient.invalidateQueries({ queryKey: ["lists-for-media"] }),
        ]);
      } else if (platform === "musubi" && musubiKind === "entries" && musubiEntriesParsed) {
        const supported = musubiEntriesParsed.entries.filter(
          (e) => e.mediaType === "movie" || e.mediaType === "tv"
        );
        const total = supported.length;
        let completed = 0;

        await runWithConcurrency(supported, IMPORT_CONCURRENCY, async (entry) => {
          try {
            const rawId = entry.tmdbId ?? entry.mediaId;
            let tmdbId: number | undefined =
              typeof rawId === "number" && Number.isFinite(rawId)
                ? rawId
                : typeof rawId === "string" && /^\d+$/.test(rawId.trim())
                  ? parseInt(rawId.trim(), 10)
                  : undefined;

            if (!tmdbId) {
              const candidates = await api.searchTmdb(
                entry.title,
                entry.mediaType as "movie" | "tv",
                entry.year ?? null
              );
              tmdbId = pickBestTmdbMatch(candidates, entry.year)?.tmdb_id;
            }

            if (!tmdbId) {
              failed++;
              errors.push(`No TMDB match: ${entry.title}`);
              return;
            }

            const [mediaItemId] = await api.importTrackerItem({
              tmdbId,
              mediaType: entry.mediaType as "movie" | "tv",
              title: entry.title,
              year: entry.year ?? null,
              status: null,
              wantToWatch: false,
              skipExisting: true,
            });

            if (mediaItemId > 0) {
              await api.saveEntry({
                media_item_id: mediaItemId,
                status:
                  entry.status && entry.status !== "none"
                    ? (entry.status as TrackStatus)
                    : null,
                logged_date: entry.loggedDate ?? null,
                date_precision: entry.datePrecision,
                is_rewatch: entry.isRewatch,
                tier: (entry.tier ?? null) as Tier | null,
                body: entry.body ?? null,
                is_review: entry.isReview,
                has_spoilers: entry.hasSpoilers,
              });
              imported++;
            }
          } catch (err) {
            failed++;
            errors.push(
              `${entry.title}: ${err instanceof Error ? err.message : String(err)}`
            );
          } finally {
            completed++;
            setProgress({ current: completed, total, label: entry.title });
          }
        });

        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["unified-diary"] }),
          queryClient.invalidateQueries({ queryKey: ["all-entries"] }),
          queryClient.invalidateQueries({ queryKey: ["media-entries"] }),
        ]);
      } else if (platform === "letterboxd" && letterboxdParsed) {
        const items = letterboxdParsed.items;
        const total = items.length;
        let completed = 0;

        await runWithConcurrency(items, IMPORT_CONCURRENCY, async (item) => {
          try {
            const candidates = await api.searchTmdb(
              item.title,
              "movie",
              item.year ?? null
            );
            const best = pickBestTmdbMatch(candidates, item.year);
            const isCompleted = destination === "completed";
            const [mediaItemId, didUpdate] = await api.importTrackerItem({
              tmdbId: best ? best.tmdb_id : null,
              externalId: best ? null : buildLetterboxdFallbackId(item),
              mediaType: "movie",
              title: best?.title || item.title,
              year: best?.year ?? item.year ?? null,
              status: isCompleted ? "completed" : null,
              wantToWatch: !isCompleted,
              tier: (item.tier ?? null) as Tier | null,
              completedAt: isCompleted ? item.date ?? null : null,
              skipExisting,
            });

            if (mediaItemId > 0) importedMediaIds.push(mediaItemId);
            if (didUpdate) imported++;
            else skipped++;
          } catch (err) {
            failed++;
            errors.push(
              `${item.title}: ${err instanceof Error ? err.message : String(err)}`
            );
          } finally {
            completed++;
            setProgress({ current: completed, total, label: item.title });
          }
        });
      } else if (platform === "trakt" && traktParsed) {
        const movies = traktParsed.movies;
        const shows = traktParsed.shows;
        const total = movies.length + shows.length;
        let completed = 0;

        await runWithConcurrency(movies, IMPORT_CONCURRENCY, async (movie) => {
          const title = movie.cleanTitle || movie.title;
          try {
            let tmdbId = movie.tmdbId;
            if (!tmdbId) {
              const candidates = await api.searchTmdb(
                title,
                "movie",
                movie.year ?? null
              );
              const best = pickBestTmdbMatch(candidates, movie.year);
              tmdbId = best?.tmdb_id;
            }

            if (!tmdbId) {
              failed++;
              errors.push(`No TMDB match: ${title}`);
              return;
            }

            const isCompleted =
              movie.status === "completed" ||
              (movie.status !== "planned" && destination === "completed");
            const [mediaItemId, didUpdate] = await api.importTrackerItem({
              tmdbId,
              mediaType: "movie",
              title,
              year: movie.year ?? null,
              status: isCompleted ? "completed" : null,
              wantToWatch: !isCompleted,
              tier: (movie.tier ?? null) as Tier | null,
              completedAt: isCompleted ? movie.watchedAt ?? null : null,
              skipExisting,
            });

            if (mediaItemId > 0) importedMediaIds.push(mediaItemId);
            if (didUpdate) imported++;
            else skipped++;
          } catch (err) {
            failed++;
            errors.push(
              `${title}: ${err instanceof Error ? err.message : String(err)}`
            );
          } finally {
            completed++;
            setProgress({ current: completed, total, label: title });
          }
        });

        await runWithConcurrency(shows, IMPORT_CONCURRENCY, async (show) => {
          try {
            let tmdbId = show.tmdbId;
            if (!tmdbId) {
              const candidates = await api.searchTmdb(
                show.title,
                "tv",
                show.year ?? null
              );
              const best = pickBestTmdbMatch(candidates, show.year);
              tmdbId = best?.tmdb_id;
            }

            if (!tmdbId) {
              failed++;
              errors.push(`No TMDB match: ${show.title}`);
              return;
            }

            const hasEpisodes = show.episodes.length > 0;
            const isWatchlist =
              show.status === "planned" ||
              (!hasEpisodes && destination === "want_to_watch");
            const status: TrackStatus | null = isWatchlist
              ? null
              : show.status === "completed"
                ? "completed"
                : "in_progress";

            const [mediaItemId, didUpdate] = await api.importTrackerItem({
              tmdbId,
              mediaType: "tv",
              title: show.title,
              year: show.year ?? null,
              status,
              wantToWatch: isWatchlist,
              tier: (show.tier ?? null) as Tier | null,
              completedAt:
                status === "completed" && show.maxTimestamp
                  ? new Date(show.maxTimestamp).toISOString()
                  : null,
              skipExisting,
            });

            if (mediaItemId > 0) importedMediaIds.push(mediaItemId);
            if (didUpdate) imported++;
            else skipped++;

            if (hasEpisodes && mediaItemId > 0) {
              const epCount = await api.importWatchedEpisodes(
                mediaItemId,
                show.episodes.map((ep) => ({
                  season_number: ep.seasonNumber,
                  episode_number: ep.episodeNumber,
                  episode_title: ep.episodeTitle ?? null,
                  watched_at: ep.watchedAt ?? null,
                }))
              );
              episodesImported += epCount;
            }
          } catch (err) {
            failed++;
            errors.push(
              `${show.title}: ${err instanceof Error ? err.message : String(err)}`
            );
          } finally {
            completed++;
            setProgress({ current: completed, total, label: show.title });
          }
        });
      }

      let addedToListName: string | null = null;
      if (targetListOption !== "none" && importedMediaIds.length > 0) {
        const uniqueIds = Array.from(new Set(importedMediaIds));
        let resolvedListId: number | null = null;
        if (targetListOption === "new") {
          const fallbackName =
            fileName.replace(/\.[^.]+$/, "").trim() || "Imported List";
          const created = await api.createCustomList({
            name: newListName.trim() || fallbackName,
            listMode: newListMode,
          });
          resolvedListId = created.id;
          addedToListName = created.name;
        } else {
          const parsedId = Number(targetListOption);
          if (Number.isFinite(parsedId) && parsedId > 0) {
            resolvedListId = parsedId;
            addedToListName =
              customLists.find((l) => l.id === parsedId)?.name ?? "Custom List";
          }
        }
        if (resolvedListId !== null) {
          await api.addItemsToList(
            resolvedListId,
            uniqueIds.map((id) => ({ media_item_id: id })),
          );
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: ["custom-lists"] }),
            queryClient.invalidateQueries({
              queryKey: ["custom-list-detail", resolvedListId],
            }),
            queryClient.invalidateQueries({ queryKey: ["lists-for-media"] }),
          ]);
        }
      }

      setResult({
        imported,
        skipped,
        failed,
        episodesImported,
        errors: errors.slice(0, 15),
      });
      await queryClient.invalidateQueries({ queryKey: ["media-list"] });
      await queryClient.invalidateQueries({ queryKey: ["filter-options"] });
      onNotify?.(
        `Import finished: ${imported} imported, ${skipped} skipped, ${failed} failed${
          addedToListName ? ` · Added to "${addedToListName}"` : ""
        }`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setParseError(`Import error: ${msg}`);
      setResult({
        imported,
        skipped,
        failed: failed + 1,
        episodesImported,
        errors: [...errors, msg].slice(0, 15),
      });
      onNotify?.(`Import failed: ${msg}`);
    } finally {
      setImporting(false);
      setProgress(null);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xs font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
          Import &amp; Export
        </h2>
        <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">
          Back up your tracked library or import watch history from supported services.
        </p>
      </div>

      {/* Export Library Card */}
      <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]/50 p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-[hsl(var(--foreground))]">
              Export Library
            </h3>
            <p className="text-xs text-[hsl(var(--muted-foreground))] mt-0.5">
              Download your tracked Movies &amp; Shows as JSON or CSV.
            </p>
          </div>

          <div className="w-full sm:w-48">
            <Select
              value={exportScope}
              onChange={(e) => setExportScope(e.target.value as ExportScope)}
              disabled={exportingFormat !== null}
            >
              <option value="all">All (Movies &amp; Shows)</option>
              <option value="movie">Movies Only</option>
              <option value="tv">Shows Only</option>
            </Select>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 pt-1">
          <Button
            variant="outline"
            size="sm"
            onClick={() => handleExport("json")}
            disabled={exportingFormat !== null}
            className="gap-2"
          >
            {exportingFormat === "json" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <FileJson className="h-3.5 w-3.5 text-emerald-400" />
            )}
            Export JSON
          </Button>

          <Button
            variant="outline"
            size="sm"
            onClick={() => handleExport("csv")}
            disabled={exportingFormat !== null}
            className="gap-2"
          >
            {exportingFormat === "csv" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <FileSpreadsheet className="h-3.5 w-3.5 text-sky-400" />
            )}
            Export CSV
          </Button>
        </div>
      </div>

      {/* Import History Card */}
      <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]/50 p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-[hsl(var(--foreground))]">
              Import History
            </h3>
            <p className="text-xs text-[hsl(var(--muted-foreground))] mt-0.5">
              {IS_DEV
                ? "Import Movies, Shows, Lists, or Entries from Musubi (Dev), Letterboxd, or Trakt.tv."
                : "Import Movies & Shows from Letterboxd or Trakt.tv exports."}
            </p>
          </div>

          {/* Platform Switcher */}
          <div className="inline-flex rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-1 gap-1">
            {(
              [
                ...(IS_DEV
                  ? ([{ id: "musubi", label: "Musubi (Dev)" }] as const)
                  : []),
                { id: "letterboxd", label: "Letterboxd" },
                { id: "trakt", label: "Trakt.tv" },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
              type="button"
              disabled={importing}
              onClick={() => handlePlatformChange(tab.id)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                platform === tab.id
                  ? "bg-[hsl(var(--card))] text-[hsl(var(--foreground))] shadow-sm border border-[hsl(var(--border))]"
                  : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
              }`}
            >
              {tab.label}
            </button>
          ))}
          </div>
        </div>

        {/* Musubi Kind Selector (Dev Only) */}
        {IS_DEV && platform === "musubi" && (
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[hsl(var(--border))]/70 bg-[hsl(var(--background))]/50 p-2.5">
              <span className="text-xs font-medium text-[hsl(var(--muted-foreground))] mr-1">
                Musubi Export Type:
              </span>
              {(
                [
                  { id: "library", label: "Library" },
                  { id: "lists", label: "Lists (Multi-List / Single)" },
                  { id: "entries", label: "Entries / Diary" },
                ] as const
              ).map((k) => (
                <button
                  key={k.id}
                  type="button"
                  disabled={importing}
                  onClick={() => {
                    setMusubiKind(k.id);
                    resetImportState();
                  }}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                    musubiKind === k.id
                      ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/40"
                      : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                  }`}
                >
                  {k.label}
                </button>
              ))}
            </div>
            {musubiKind === "entries" && (
              <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                Diary and Entries share one timeline in Watchflow—import your Musubi <strong className="text-[hsl(var(--foreground))]">Entries</strong> export (not both) to avoid duplicates.
              </p>
            )}
          </div>
        )}

        {platform === "letterboxd" ? (
          <LetterboxdImportPlan
            onNotify={onNotify}
            onRunningChange={setImporting}
          />
        ) : (
          <>
        {/* File Picker & Options */}
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,.csv"
              onChange={handleFileSelected}
              disabled={importing}
              className="hidden"
            />
            <Button
              variant="secondary"
              size="sm"
              onClick={() => fileInputRef.current?.click()}
              disabled={importing}
              className="gap-2"
            >
              <Upload className="h-3.5 w-3.5" />
              {fileName ? "Change File" : "Choose Export File"}
            </Button>
            {fileName && (
              <span className="text-xs text-[hsl(var(--foreground))] font-mono truncate max-w-xs">
                {fileName}
              </span>
            )}
          </div>

          {platform !== "musubi" && (
            <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
              <span className="text-xs text-[hsl(var(--muted-foreground))]">
                Import destination:
              </span>
              <div className="w-full sm:w-52">
                <Select
                  value={destination}
                  onChange={(e) =>
                    setDestination(e.target.value as ImportDestination)
                  }
                  disabled={importing}
                >
                  <option value="completed">Watched (Completed)</option>
                  <option value="want_to_watch">Want to Watch</option>
                </Select>
              </div>
            </div>
          )}

          {!(platform === "musubi" && musubiKind !== "library") && (
            <>
              <label className="flex items-center gap-2 text-xs text-[hsl(var(--foreground))] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={skipExisting}
                  onChange={(e) => setSkipExisting(e.target.checked)}
                  disabled={importing}
                  className="rounded border-[hsl(var(--border))] accent-[hsl(var(--primary))]"
                />
                Skip items already in library
              </label>

              <div className="space-y-2 pt-1">
                <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
                  <span className="text-xs text-[hsl(var(--muted-foreground))]">
                    Also add to Custom List:
                  </span>
                  <div className="w-full sm:w-64">
                    <Select
                      value={targetListOption}
                      onChange={(e) => setTargetListOption(e.target.value)}
                      disabled={importing}
                    >
                      <option value="none">None (Library / Tracking only)</option>
                      <option value="new">+ Create New List...</option>
                      {customLists.map((l) => (
                        <option key={l.id} value={String(l.id)}>
                          {l.name} ({l.item_count})
                        </option>
                      ))}
                    </Select>
                  </div>
                </div>

                {targetListOption === "new" && (
                  <div className="flex flex-wrap items-center gap-2 pl-0 sm:pl-36">
                    <input
                      type="text"
                      value={newListName}
                      onChange={(e) => setNewListName(e.target.value)}
                      placeholder="New list name (optional)..."
                      disabled={importing}
                      className="h-8 rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-2.5 text-xs text-[hsl(var(--foreground))] placeholder:text-[hsl(var(--muted-foreground))]"
                    />
                    <Select
                      value={newListMode}
                      onChange={(e) =>
                        setNewListMode(e.target.value as "standard" | "ranked")
                      }
                      disabled={importing}
                      className="w-32"
                    >
                      <option value="standard">Standard</option>
                      <option value="ranked">Ranked</option>
                    </Select>
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {/* Parse Error */}
        {parseError && (
          <div className="flex items-start gap-2 rounded-md border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-400">
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>{parseError}</span>
          </div>
        )}

        {/* Preview Summary */}
        {previewSummary && (
          <div className="rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-3 space-y-2">
            <div className="text-xs font-medium text-[hsl(var(--foreground))]">
              Ready to import ({previewSummary.totalImportable} title
              {previewSummary.totalImportable === 1 ? "" : "s"}):
            </div>
            <div className="flex flex-wrap gap-2">
              {previewSummary.lines.map((line) => (
                <span
                  key={line}
                  className="inline-flex items-center rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-2 py-0.5 text-xs text-[hsl(var(--muted-foreground))]"
                >
                  {line}
                </span>
              ))}
            </div>

            <div className="pt-1 flex items-center gap-2">
              <Button
                variant="default"
                size="sm"
                onClick={handleRunImport}
                disabled={importing || previewSummary.totalImportable === 0}
                className="gap-2"
              >
                {importing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
                {importing ? "Importing..." : "Start Import"}
              </Button>
            </div>
          </div>
        )}

        {/* Progress */}
        {progress && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs text-[hsl(var(--muted-foreground))]">
              <span className="truncate">
                Importing {progress.label}...
              </span>
              <span className="font-mono shrink-0 ml-2">
                {progress.current} / {progress.total}
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[hsl(var(--background))]">
              <div
                className="h-full bg-[hsl(var(--primary))] transition-all duration-200"
                style={{
                  width: `${Math.round((progress.current / Math.max(progress.total, 1)) * 100)}%`,
                }}
              />
            </div>
          </div>
        )}

        {/* Result Summary */}
        {result && (
          <div className="rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-3 space-y-2 text-xs">
            <div className="flex items-center gap-2 font-medium text-[hsl(var(--foreground))]">
              <CheckCircle2 className="h-4 w-4 text-emerald-400" />
              <span>
                Imported {result.imported} · Skipped {result.skipped} · Failed{" "}
                {result.failed}
                {result.episodesImported > 0
                  ? ` · ${result.episodesImported} episodes logged`
                  : ""}
              </span>
            </div>
            {result.errors.length > 0 && (
              <ul className="space-y-1 text-[11px] text-red-400 pl-6 list-disc">
                {result.errors.map((err, idx) => (
                  <li key={idx}>{err}</li>
                ))}
              </ul>
            )}
          </div>
        )}
          </>
        )}
      </div>

      {/* Hidden Files & Titles Card */}
      <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]/50 p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-[hsl(var(--foreground))]">
              Hidden Files &amp; Titles
            </h3>
            <p className="text-xs text-[hsl(var(--muted-foreground))] mt-0.5">
              Titles hidden with &ldquo;Hide from Library (Keep Files)&rdquo; stay on
              disk but are skipped by scans. Show in library to let the next scan
              pick them up again.
            </p>
          </div>
          {ignoredPaths.length > 0 && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => void handleUnignoreAll()}
              disabled={ignoredBusy !== null}
              className="gap-2"
            >
              {ignoredBusy === "*" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RotateCcw className="h-3.5 w-3.5" />
              )}
              Show All in Library
            </Button>
          )}
        </div>
        {ignoredLoading ? (
          <div className="flex items-center gap-2 text-xs text-[hsl(var(--muted-foreground))]">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            Loading hidden files...
          </div>
        ) : ignoredPaths.length === 0 ? (
          <p className="text-xs text-[hsl(var(--muted-foreground))]">
            No hidden files.
          </p>
        ) : (
          <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
            {ignoredPaths.map((entry) => (
              <div
                key={entry.file_path}
                className="flex items-center justify-between gap-3 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-3 py-2"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-xs font-medium text-[hsl(var(--foreground))]">
                      {entry.title ?? "Unknown title"}
                    </span>
                    <span className="font-mono text-[10px] text-[hsl(var(--muted-foreground))] tabular-nums">
                      {entry.created_at.slice(0, 10)}
                    </span>
                  </div>
                  <Tooltip content={entry.file_path} side="top" className="block w-full" multiline>
                    <p className="truncate font-mono text-[11px] text-[hsl(var(--muted-foreground))]">
                      {entry.file_name}
                    </p>
                  </Tooltip>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void handleUnignore(entry.file_path)}
                  disabled={ignoredBusy !== null}
                  className="shrink-0 gap-1.5"
                >
                  {ignoredBusy === entry.file_path ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RotateCcw className="h-3.5 w-3.5" />
                  )}
                  Show in Library
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
