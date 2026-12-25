import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  BookOpen,
  Calendar,
  CheckCheck,
  Clock,
  Film,
  HardDrive,
  Library,
  Tv,
  User,
} from "lucide-react";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { Select } from "@/components/ui/select";
import { TierIcon } from "@/components/ui/tier-badge";
import { Tooltip } from "@/components/ui/tooltip";
import { api } from "@/lib/api";
import { TIERS, TIER_CONFIG } from "@/lib/tiers";
import type { Tier, TrackStatus } from "@/types";
import { cn, formatDuration } from "@/lib/utils";

interface StatsViewProps {
  mediaType: "all" | "movie" | "tv";
  onOpenStatus?: (status: TrackStatus) => void;
  onOpenTier?: (tier: Tier | "unrated") => void;
  onOpenGenre?: (genre: string) => void;
  onOpenDirector?: (director: string) => void;
}

type StatsMode = "library" | "diary";

const STATS_VIEW_KEY = "watchflow_stats_view";

interface SavedStatsView {
  mode: StatsMode;
  timeframe: string;
}

function loadSavedStatsView(): SavedStatsView {
  const defaults: SavedStatsView = { mode: "library", timeframe: "all" };
  try {
    const raw = localStorage.getItem(STATS_VIEW_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<SavedStatsView>;
    return {
      mode: parsed.mode === "diary" ? "diary" : "library",
      timeframe:
        typeof parsed.timeframe === "string" && parsed.timeframe.trim()
          ? parsed.timeframe
          : "all",
    };
  } catch {
    return defaults;
  }
}

const TIER_BAR_COLOR: Record<Tier, string> = {
  favorite: "bg-amber-400",
  loved: "bg-rose-400",
  liked: "bg-sky-400",
  mixed: "bg-slate-400",
  disliked: "bg-orange-400",
};

export function StatsView({
  mediaType,
  onOpenStatus,
  onOpenTier,
  onOpenGenre,
  onOpenDirector,
}: StatsViewProps) {
  const [savedView] = useState<SavedStatsView>(() => loadSavedStatsView());
  const [mode, setMode] = useState<StatsMode>(savedView.mode);
  const [timeframe, setTimeframe] = useState<string>(savedView.timeframe);
  const diaryMode = mode === "diary";

  // Remember the selected mode and diary timeframe across tab navigation and
  // restarts, matching how Discover/Settings keep their view state.
  useEffect(() => {
    try {
      localStorage.setItem(STATS_VIEW_KEY, JSON.stringify({ mode, timeframe }));
    } catch {
      // ignore storage errors
    }
  }, [mode, timeframe]);

  const { data: stats, isLoading } = useQuery({
    queryKey: ["library-stats", mediaType, mode, diaryMode ? timeframe : "all"],
    queryFn: () =>
      api.getLibraryStats({
        mediaType,
        mode,
        timeframe: diaryMode ? timeframe : "all",
      }),
  });

  const completionPct = useMemo(() => {
    if (!stats || stats.total_tracked === 0) return 0;
    return Math.round((stats.completed_count / stats.total_tracked) * 100);
  }, [stats]);

  const statusRows = useMemo(() => {
    if (!stats) return [];
    return [
      {
        id: "completed" as TrackStatus,
        label: mediaType === "movie" ? "Watched" : "Completed",
        count: stats.completed_count,
        bar: "bg-emerald-400",
      },
      {
        id: "in_progress" as TrackStatus,
        label: "Active",
        count: stats.in_progress_count,
        bar: "bg-sky-400",
      },
      {
        id: "planned" as TrackStatus,
        label: "Planned",
        count: stats.planned_count,
        bar: "bg-amber-400",
      },
      {
        id: "on_hold" as TrackStatus,
        label: "On Hold",
        count: stats.on_hold_count,
        bar: "bg-violet-400",
      },
      {
        id: "dropped" as TrackStatus,
        label: "Dropped",
        count: stats.dropped_count,
        bar: "bg-rose-400",
      },
    ];
  }, [stats, mediaType]);

  const tierRows = useMemo(() => {
    if (!stats) return [];
    const counts: Record<Tier, number> = {
      favorite: stats.tier_favorite,
      loved: stats.tier_loved,
      liked: stats.tier_liked,
      mixed: stats.tier_mixed,
      disliked: stats.tier_disliked,
    };
    return [
      ...TIERS.map((t) => ({
        id: t as Tier | "unrated",
        label: TIER_CONFIG[t].label,
        count: counts[t],
        bar: TIER_BAR_COLOR[t],
        tier: t,
      })),
      {
        id: "unrated" as const,
        label: "Unrated",
        count: stats.tier_unrated,
        bar: "bg-zinc-600",
        tier: null,
      },
    ];
  }, [stats]);

  const maxTierCount = useMemo(
    () => Math.max(1, ...tierRows.map((r) => r.count)),
    [tierRows],
  );

  const maxGenreCount = useMemo(
    () => Math.max(1, ...(stats?.top_genres.map((g) => g.count) ?? [1])),
    [stats],
  );

  const maxDirectorCount = useMemo(
    () => Math.max(1, ...(stats?.top_directors.map((d) => d.count) ?? [1])),
    [stats],
  );

  const maxDecadeCount = useMemo(
    () => Math.max(1, ...(stats?.decades.map((d) => d.count) ?? [1])),
    [stats],
  );

  const maxActivityCount = useMemo(
    () => Math.max(1, ...(stats?.activity.map((a) => a.count) ?? [1])),
    [stats],
  );

  return (
    <div className="space-y-6 pb-16">
      {/* F2: standard sticky full-bleed toolbar row — the page name lives in
          the header pill. Library is an all-time snapshot; Diary filters by
          diary entry dates only, so imports never look like watch activity. */}
      <div className="sticky -top-6 z-30 -mx-6 -mt-6 flex h-16 flex-nowrap items-center justify-between gap-3 border-b border-[hsl(var(--border))] bg-[hsl(var(--background))]/95 px-6 backdrop-blur-md">
        <div className="flex min-w-0 items-center gap-2">
          <SegmentedTabs
            ariaLabel="Stats mode"
            value={mode}
            onChange={setMode}
            className="shrink-0"
            items={[
              { id: "library", label: "Library", Icon: Library },
              { id: "diary", label: "Diary", Icon: BookOpen },
            ]}
          />
          {diaryMode && (
            <div className="w-44 shrink-0">
              <Select
                size="sm"
                value={timeframe}
                onChange={(e) => setTimeframe(e.target.value)}
                className="w-full"
              >
                <option value="all">All Time</option>
                <option value="this_year">This Year</option>
                <option value="past_year">Past 12 Months</option>
                <option value="past_30_days">Past 30 Days</option>
                {(stats?.available_years ?? []).map((yr) => (
                  <option key={yr} value={String(yr)}>
                    {yr}
                  </option>
                ))}
              </Select>
            </div>
          )}
        </div>
        <span className="truncate text-xs text-[hsl(var(--muted-foreground))]">
          {diaryMode
            ? "Filtered by diary entry dates"
            : "All-time library snapshot"}
        </span>
      </div>

      {isLoading || !stats ? (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
          {Array.from({ length: 5 }).map((_, i) => (
            <div
              key={i}
              className="h-24 animate-pulse rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]/40"
            />
          ))}
        </div>
      ) : (
        <>
          {/* KPI Cards */}
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
            <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]/60 p-4">
              <div className="flex items-center justify-between text-xs text-[hsl(var(--muted-foreground))]">
                <span>{diaryMode ? "Diary Titles" : "Tracked Titles"}</span>
                <Film className="h-3.5 w-3.5 text-emerald-400" />
              </div>
              <div className="mt-2 text-2xl font-semibold tabular-nums text-[hsl(var(--foreground))]">
                {stats.total_tracked}
              </div>
              <div className="mt-1 text-[11px] text-[hsl(var(--muted-foreground))]">
                {stats.movies_count} Movies · {stats.tv_count} Shows
              </div>
            </div>

            <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]/60 p-4">
              <div className="flex items-center justify-between text-xs text-[hsl(var(--muted-foreground))]">
                <span>Watch Time</span>
                <Clock className="h-3.5 w-3.5 text-sky-400" />
              </div>
              <div className="mt-2 text-2xl font-semibold tabular-nums text-[hsl(var(--foreground))]">
                {formatDuration(stats.total_watch_minutes)}
              </div>
              <div className="mt-1 text-[11px] text-[hsl(var(--muted-foreground))]">
                {diaryMode
                  ? "Estimated from dated movie entries"
                  : `${Math.round(stats.total_watch_minutes / 60)}h total`}
              </div>
            </div>

            <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]/60 p-4">
              <div className="flex items-center justify-between text-xs text-[hsl(var(--muted-foreground))]">
                <span>Completed</span>
                <CheckCheck className="h-3.5 w-3.5 text-emerald-400" />
              </div>
              <div className="mt-2 text-2xl font-semibold tabular-nums text-[hsl(var(--foreground))]">
                {stats.completed_count}
              </div>
              <div className="mt-1 text-[11px] text-[hsl(var(--muted-foreground))]">
                {diaryMode
                  ? `${completionPct}% of logged titles`
                  : `${completionPct}% of tracked · ${stats.episodes_watched} eps`}
              </div>
            </div>

            <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]/60 p-4">
              <div className="flex items-center justify-between text-xs text-[hsl(var(--muted-foreground))]">
                <span>Entries &amp; Reviews</span>
                <BookOpen className="h-3.5 w-3.5 text-amber-400" />
              </div>
              <div className="mt-2 text-2xl font-semibold tabular-nums text-[hsl(var(--foreground))]">
                {stats.entries_count}
              </div>
              <div className="mt-1 text-[11px] text-[hsl(var(--muted-foreground))]">
                {stats.reviews_count} Reviews · {stats.rewatches_count} Rewatches
              </div>
            </div>

            <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]/60 p-4">
              <div className="flex items-center justify-between text-xs text-[hsl(var(--muted-foreground))]">
                <span>Storage</span>
                <HardDrive className="h-3.5 w-3.5 text-violet-400" />
              </div>
              <div className="mt-2 text-2xl font-semibold tabular-nums text-[hsl(var(--foreground))]">
                {stats.on_disk_count}
              </div>
              <div className="mt-1 text-[11px] text-[hsl(var(--muted-foreground))]">
                On Disk · {stats.off_disk_count} Off Disk
              </div>
            </div>
          </div>

          {/* Status Breakdown & Tier Distribution */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Status Breakdown */}
            <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]/60 p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-[hsl(var(--foreground))]">
                  Status Breakdown
                </h2>
                <span className="text-xs text-[hsl(var(--muted-foreground))]">
                  {stats.total_tracked} titles
                </span>
              </div>

              {/* Stacked bar */}
              <div className="flex h-3 w-full overflow-hidden rounded-full bg-[hsl(var(--background))]">
                {statusRows.map((row) => {
                  const pct =
                    stats.total_tracked > 0
                      ? (row.count / stats.total_tracked) * 100
                      : 0;
                  if (pct <= 0) return null;
                  return (
                    <Tooltip
                      key={row.id}
                      content={`${row.label}: ${row.count}`}
                      side="top"
                      className="h-full"
                      style={{ width: `${pct}%` }}
                    >
                      <div className={cn("h-full w-full transition-all", row.bar)} />
                    </Tooltip>
                  );
                })}
              </div>

              <div className="space-y-2">
                {statusRows.map((row) => {
                  const pct =
                    stats.total_tracked > 0
                      ? Math.round((row.count / stats.total_tracked) * 100)
                      : 0;
                  return (
                    <button
                      key={row.id}
                      type="button"
                      onClick={() => onOpenStatus?.(row.id)}
                      className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-xs transition-colors hover:bg-[hsl(var(--accent))]/40 cursor-pointer"
                    >
                      <span className="flex items-center gap-2 text-[hsl(var(--foreground))]">
                        <span className={cn("h-2.5 w-2.5 rounded-full", row.bar)} />
                        <span>{row.label}</span>
                      </span>
                      <span className="font-mono text-[hsl(var(--muted-foreground))] tabular-nums">
                        {row.count} ({pct}%)
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Tier Distribution */}
            <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]/60 p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-[hsl(var(--foreground))]">
                  Tier Distribution
                </h2>
                <span className="text-xs text-[hsl(var(--muted-foreground))]">
                  Click to filter
                </span>
              </div>

              <div className="space-y-2.5">
                {tierRows.map((row) => {
                  const widthPct = (row.count / maxTierCount) * 100;
                  return (
                    <button
                      key={row.id}
                      type="button"
                      onClick={() => onOpenTier?.(row.id)}
                      className="group flex w-full items-center gap-3 rounded-lg px-2 py-1 text-xs transition-colors hover:bg-[hsl(var(--accent))]/40 cursor-pointer"
                    >
                      <span className="flex w-24 shrink-0 items-center gap-1.5 text-[hsl(var(--foreground))]">
                        {row.tier ? (
                          <TierIcon tier={row.tier} className="h-3.5 w-3.5" />
                        ) : (
                          <span className="inline-block h-3.5 w-3.5 rounded-full bg-zinc-600/60" />
                        )}
                        <span className="truncate">{row.label}</span>
                      </span>
                      <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-[hsl(var(--background))]">
                        <div
                          style={{ width: `${widthPct}%` }}
                          className={cn("h-full rounded-full transition-all", row.bar)}
                        />
                      </div>
                      <span className="w-10 text-right font-mono text-[hsl(var(--muted-foreground))] tabular-nums">
                        {row.count}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Monthly Activity & Release Decades */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Watch Activity */}
            <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]/60 p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="flex items-center gap-2 text-sm font-semibold text-[hsl(var(--foreground))]">
                  <Calendar className="h-4 w-4 text-emerald-400" />
                  Recent Activity
                </h2>
                <span className="text-xs text-[hsl(var(--muted-foreground))]">
                  Last 12 active months
                </span>
              </div>

              {stats.activity.length === 0 ? (
                <p className="py-10 text-center text-xs text-[hsl(var(--muted-foreground))]">
                  No dated diary entries yet.
                </p>
              ) : (
                <div className="flex h-36 items-end gap-2 pt-4">
                  {stats.activity.map((b) => {
                    const heightPct = Math.max(8, (b.count / maxActivityCount) * 100);
                    return (
                      <Tooltip
                        key={b.period}
                        content={`${b.period}: ${b.count} entries`}
                        side="top"
                        className="flex-1 flex-col items-center gap-1.5"
                      >
                        <span className="font-mono text-[10px] text-[hsl(var(--muted-foreground))] tabular-nums">
                          {b.count}
                        </span>
                        <div className="flex w-full flex-1 items-end">
                          <div
                            style={{ height: `${heightPct}%` }}
                            className="w-full rounded-t-md bg-emerald-500/75 transition-all hover:bg-emerald-400"
                          />
                        </div>
                        <span className="font-mono text-[9px] text-[hsl(var(--muted-foreground))]">
                          {b.period.slice(2)}
                        </span>
                      </Tooltip>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Release Decades */}
            <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]/60 p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="flex items-center gap-2 text-sm font-semibold text-[hsl(var(--foreground))]">
                  <Tv className="h-4 w-4 text-sky-400" />
                  Release Decades
                </h2>
              </div>

              {stats.decades.length === 0 ? (
                <p className="py-10 text-center text-xs text-[hsl(var(--muted-foreground))]">
                  No release years available.
                </p>
              ) : (
                <div className="space-y-2">
                  {stats.decades.map((d) => {
                    const pct = (d.count / maxDecadeCount) * 100;
                    return (
                      <div key={d.label} className="flex items-center gap-3 text-xs">
                        <span className="w-12 shrink-0 font-mono text-[hsl(var(--foreground))]">
                          {d.label}
                        </span>
                        <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-[hsl(var(--background))]">
                          <div
                            style={{ width: `${pct}%` }}
                            className="h-full rounded-full bg-sky-400/80"
                          />
                        </div>
                        <span className="w-10 text-right font-mono text-[hsl(var(--muted-foreground))] tabular-nums">
                          {d.count}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Top Genres & Top Directors */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Top Genres */}
            <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]/60 p-5 space-y-4">
              <h2 className="text-sm font-semibold text-[hsl(var(--foreground))]">
                Top Genres
              </h2>
              {stats.top_genres.length === 0 ? (
                <p className="py-6 text-center text-xs text-[hsl(var(--muted-foreground))]">
                  No genre data yet.
                </p>
              ) : (
                <div className="space-y-2">
                  {stats.top_genres.map((g) => {
                    const pct = (g.count / maxGenreCount) * 100;
                    return (
                      <button
                        key={g.label}
                        type="button"
                        onClick={() => onOpenGenre?.(g.label)}
                        className="flex w-full items-center gap-3 rounded-lg px-2 py-1 text-xs transition-colors hover:bg-[hsl(var(--accent))]/40 cursor-pointer"
                      >
                        <span className="w-28 shrink-0 truncate text-left text-[hsl(var(--foreground))]">
                          {g.label}
                        </span>
                        <div className="h-2 flex-1 overflow-hidden rounded-full bg-[hsl(var(--background))]">
                          <div
                            style={{ width: `${pct}%` }}
                            className="h-full rounded-full bg-emerald-400/80"
                          />
                        </div>
                        <span className="w-8 text-right font-mono text-[hsl(var(--muted-foreground))] tabular-nums">
                          {g.count}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Top Directors */}
            <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]/60 p-5 space-y-4">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-[hsl(var(--foreground))]">
                <User className="h-4 w-4 text-amber-400" />
                Top Directors
              </h2>
              {stats.top_directors.length === 0 ? (
                <p className="py-6 text-center text-xs text-[hsl(var(--muted-foreground))]">
                  No director data yet.
                </p>
              ) : (
                <div className="space-y-2">
                  {stats.top_directors.map((d) => {
                    const pct = (d.count / maxDirectorCount) * 100;
                    return (
                      <button
                        key={d.label}
                        type="button"
                        onClick={() => onOpenDirector?.(d.label)}
                        className="flex w-full items-center gap-3 rounded-lg px-2 py-1 text-xs transition-colors hover:bg-[hsl(var(--accent))]/40 cursor-pointer"
                      >
                        <span className="w-36 shrink-0 truncate text-left text-[hsl(var(--foreground))]">
                          {d.label}
                        </span>
                        <div className="h-2 flex-1 overflow-hidden rounded-full bg-[hsl(var(--background))]">
                          <div
                            style={{ width: `${pct}%` }}
                            className="h-full rounded-full bg-amber-400/80"
                          />
                        </div>
                        <span className="w-8 text-right font-mono text-[hsl(var(--muted-foreground))] tabular-nums">
                          {d.count}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
