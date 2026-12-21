import { useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { save } from "@tauri-apps/plugin-dialog";
import {
  CheckCircle2,
  Download,
  FileJson,
  FileSpreadsheet,
  Loader2,
  Upload,
  AlertCircle,
} from "lucide-react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import {
  downloadFile,
  exportLibraryToCSV,
  exportLibraryToJSON,
  parseLetterboxdCSV,
  type ParsedLetterboxdFile,
} from "@/lib/letterboxd";
import { parseMusubiFile, type ParsedMusubiFile } from "@/lib/musubi";
import { parseTraktFile, type ParsedTraktFile } from "@/lib/trakt";
import type { MediaItem, PlannedPriority, Tier, TrackStatus } from "@/types";

type ExportScope = "all" | "movie" | "tv";
type ImportPlatform = "musubi" | "letterboxd" | "trakt";
type ImportDestination = "completed" | "want_to_watch";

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
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Export state
  const [exportScope, setExportScope] = useState<ExportScope>("all");
  const [exportingFormat, setExportingFormat] = useState<"json" | "csv" | null>(
    null
  );

  // Import state
  const [platform, setPlatform] = useState<ImportPlatform>("musubi");
  const [destination, setDestination] = useState<ImportDestination>("completed");
  const [skipExisting, setSkipExisting] = useState(true);
  const [fileName, setFileName] = useState<string>("");
  const [parseError, setParseError] = useState<string | null>(null);

  const [musubiParsed, setMusubiParsed] = useState<ParsedMusubiFile | null>(null);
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
    setLetterboxdParsed(null);
    setTraktParsed(null);

    try {
      const content = await file.text();
      if (platform === "musubi") {
        const parsed = parseMusubiFile(content, file.name);
        setMusubiParsed(parsed);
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
    if (platform === "musubi" && musubiParsed) {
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
  }, [platform, musubiParsed, letterboxdParsed, traktParsed]);

  const handleRunImport = async () => {
    if (importing) return;
    setImporting(true);
    setResult(null);

    let imported = 0;
    let skipped = 0;
    let failed = 0;
    let episodesImported = 0;
    const errors: string[] = [];

    try {
      if (platform === "musubi" && musubiParsed) {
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

            const customExternalId =
              !tmdbId && typeof rawId === "string" && rawId.trim().length > 0
                ? rawId.trim()
                : null;

            if (!tmdbId && !customExternalId) {
              const candidates = await api.searchTmdb(
                item.title,
                item.mediaType as "movie" | "tv",
                item.year ?? null
              );
              const best = pickBestTmdbMatch(candidates, item.year);
              tmdbId = best?.tmdb_id;
            }

            if (!tmdbId && !customExternalId) {
              failed++;
              errors.push(`No TMDB match: ${item.title}`);
              return;
            }

            const status: TrackStatus | null =
              item.status === "none" ? null : (item.status as TrackStatus);
            const [, didUpdate] = await api.importTrackerItem({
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
            const [, didUpdate] = await api.importTrackerItem({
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
            const [, didUpdate] = await api.importTrackerItem({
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
        `Import finished: ${imported} imported, ${skipped} skipped, ${failed} failed`
      );
    } finally {
      setImporting(false);
      setProgress(null);
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-xs font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
          Import &amp; Export
        </h2>
        <p className="mt-0.5 text-xs text-[hsl(var(--muted-foreground))]">
          Export your tracked library or import watch history from Musubi, Letterboxd, or Trakt.tv.
        </p>
      </div>

      {/* Export Library */}
      <div className="space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h3 className="text-sm font-medium text-[hsl(var(--foreground))]">
              Export Library
            </h3>
            <p className="text-xs text-[hsl(var(--muted-foreground))] mt-0.5">
              Download your tracked Movies &amp; Shows as Musubi-compatible JSON or CSV.
            </p>
          </div>

          <div className="w-full sm:w-44">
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

        <div className="flex flex-wrap items-center gap-2.5">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => handleExport("json")}
            disabled={exportingFormat !== null}
            className="gap-2"
          >
            {exportingFormat === "json" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <FileJson className="h-3.5 w-3.5" />
            )}
            Export JSON
          </Button>

          <Button
            variant="secondary"
            size="sm"
            onClick={() => handleExport("csv")}
            disabled={exportingFormat !== null}
            className="gap-2"
          >
            {exportingFormat === "csv" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <FileSpreadsheet className="h-3.5 w-3.5" />
            )}
            Export CSV
          </Button>
        </div>
      </div>

      <div className="border-t border-[hsl(var(--border))]/60 pt-5 space-y-4">
        <div>
          <h3 className="text-sm font-medium text-[hsl(var(--foreground))]">
            Import Library
          </h3>
          <p className="text-xs text-[hsl(var(--muted-foreground))] mt-0.5">
            Import Movies &amp; Shows from Musubi, Letterboxd, or Trakt.tv exports.
          </p>
        </div>

        {/* Platform Switcher */}
        <div className="inline-flex rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-1 gap-1">
          {(
            [
              { id: "musubi", label: "Musubi Export" },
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

        {/* File Picker & Options */}
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <input
              ref={fileInputRef}
              type="file"
              accept={platform === "letterboxd" ? ".csv" : ".json,.csv"}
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
      </div>
    </div>
  );
}
