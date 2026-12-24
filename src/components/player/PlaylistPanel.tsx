import { useEffect, useRef } from "react";
import { Download, Eye, ListVideo, Play } from "lucide-react";
import type { PlaylistRow } from "@/lib/player/playlist";
import { cn } from "@/lib/utils";
import { Select } from "@/components/ui/select";
import { Tooltip } from "@/components/ui/tooltip";
import PlayerDockedPanel from "./PlayerDockedPanel";

interface PlaylistPanelProps {
  /** Seasons offered by the select (TMDB seasons, else local seasons). */
  seasons: readonly number[];
  /** Season currently listed. */
  season: number;
  onSeasonChange: (season: number) => void;
  rows: readonly PlaylistRow[];
  /** True while the season data is still being fetched. */
  loading?: boolean;
  /** Plays a downloaded episode. */
  onSelect: (row: PlaylistRow) => void;
  /** Asks the main window to open that episode's download options. */
  onFindDownload: (row: PlaylistRow) => void;
  onClose: () => void;
}

/**
 * TV episode playlist (E4): every episode of the selected season, showing
 * which one is playing, which are watched and which are missing from disk.
 * Its own docked panel beside the stage so the video stays visible.
 */
export default function PlaylistPanel({
  seasons,
  season,
  onSeasonChange,
  rows,
  loading = false,
  onSelect,
  onFindDownload,
  onClose,
}: PlaylistPanelProps) {
  const currentRef = useRef<HTMLButtonElement | null>(null);
  const watchedCount = rows.filter((row) => row.watched).length;

  // Bring the playing episode into view when the panel opens or the season changes.
  useEffect(() => {
    currentRef.current?.scrollIntoView({ block: "nearest" });
  }, [season, rows.length]);

  const seasonOptions = seasons.length > 0 ? seasons : [season];

  return (
    <PlayerDockedPanel
      onClose={onClose}
      closeLabel="Close playlist panel"
      bodyRole="dialog"
      bodyLabel="Playlist"
      header={
        <h2 className="flex min-w-0 items-center gap-2 px-1.5 text-[13px] font-medium text-zinc-100">
          <ListVideo className="h-4 w-4 shrink-0 text-zinc-400" strokeWidth={1.75} />
          <span className="truncate">Playlist</span>
        </h2>
      }
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[12px] text-zinc-400">
          <span>Season</span>
          <Select
            value={String(season)}
            onChange={(event) => onSeasonChange(Number(event.target.value))}
            size="sm"
            className="w-36"
          >
            {seasonOptions.map((number) => (
              <option key={number} value={number}>
                Season {number}
              </option>
            ))}
          </Select>
        </div>
        <span className="shrink-0 text-[11px] tabular-nums text-zinc-500">
          {watchedCount} of {rows.length} watched
        </span>
      </div>

      {rows.length === 0 ? (
        <p className="rounded-lg border border-white/5 bg-white/[0.03] px-3 py-3 text-xs text-zinc-400">
          {loading ? "Loading episodes…" : "No episodes found for this season."}
        </p>
      ) : (
        <div role="list" aria-label="Episodes" className="flex flex-col gap-1">
          {rows.map((row) => {
            const code = `S${String(row.season).padStart(2, "0")}E${String(row.episode).padStart(2, "0")}`;
            if (!row.downloaded || !row.filePath) {
              return (
                <div
                  key={`${row.season}-${row.episode}`}
                  role="listitem"
                  className="flex items-center gap-2 rounded-lg border border-white/5 bg-white/[0.02] px-3 py-2"
                >
                  {/* Same leading slot as the play icon: the eye marks a watched episode. */}
                  <span className="flex w-4 shrink-0 items-center justify-center">
                    {row.watched && (
                      <Eye
                        className="h-3.5 w-3.5 shrink-0 text-emerald-400/80"
                        strokeWidth={1.75}
                        aria-label="Watched"
                      />
                    )}
                  </span>
                  <span className="w-14 shrink-0 text-[11px] tabular-nums text-zinc-500">
                    {code}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] text-zinc-500">{row.name}</span>
                    <span className="block text-[11px] text-zinc-600">Not downloaded</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => onFindDownload(row)}
                    aria-label={`Find download for ${code} ${row.name}`}
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-emerald-400/30 bg-emerald-500/10 px-2 py-1 text-[11px] font-medium text-emerald-200 transition-colors hover:bg-emerald-500/20 focus-visible:outline-none"
                  >
                    <Download className="h-3 w-3" strokeWidth={1.75} />
                    Find download
                  </button>
                </div>
              );
            }
            return (
              <Tooltip
                key={`${row.season}-${row.episode}`}
                content={`Play ${code} — ${row.name}`}
                side="left"
                className="w-full"
                multiline
              >
                <button
                  ref={row.current ? currentRef : undefined}
                  type="button"
                  role="listitem"
                  onClick={() => onSelect(row)}
                  aria-current={row.current ? "true" : undefined}
                  className={cn(
                    "flex w-full cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-left transition-colors focus-visible:outline-none",
                    row.current
                      ? "border-emerald-500/40 bg-emerald-500/10"
                      : "border-white/5 bg-white/[0.03] hover:border-white/10 hover:bg-white/[0.06]",
                  )}
                >
                {/* Leading marker column: play = now playing, eye = watched. */}
                <span className="flex w-4 shrink-0 items-center justify-center">
                  {row.current ? (
                    <Play
                      className="h-3.5 w-3.5 shrink-0 fill-current text-emerald-300"
                      strokeWidth={2}
                      aria-label="Now playing"
                    />
                  ) : row.watched ? (
                    <Eye
                      className="h-3.5 w-3.5 shrink-0 text-emerald-400"
                      strokeWidth={1.75}
                      aria-label="Watched"
                    />
                  ) : null}
                </span>
                <span
                  className={cn(
                    "w-14 shrink-0 text-[11px] tabular-nums",
                    row.current ? "text-emerald-300" : "text-zinc-500",
                  )}
                >
                  {code}
                </span>
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate text-[13px] font-medium",
                    row.current ? "text-emerald-200" : "text-zinc-100",
                  )}
                >
                  {row.name}
                </span>
                {row.runtime != null && (
                  <span className="shrink-0 text-[11px] tabular-nums text-zinc-500">
                    {row.runtime}m
                  </span>
                )}
                </button>
              </Tooltip>
            );
          })}
        </div>
      )}

      <p className="mt-auto pt-4 text-[11px] text-zinc-500">
        Click an episode on disk to play it · Esc to close
      </p>
    </PlayerDockedPanel>
  );
}
