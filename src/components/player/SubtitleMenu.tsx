import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Captions,
  Check,
  ChevronRight,
  Download,
  FilePlus,
  Loader2,
  Palette,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { SubtitleChoice, SubtitleTrack } from "@/lib/player/tracks";
import { SubtitleStyleControls } from "@/components/SubtitleStyleControls";
import { hasOpenPicker } from "@/lib/ui/pickers";
import type { SubtitleStyle } from "@/lib/subtitles/style";
import type { SubtitleOption } from "@/types";

interface SubtitleMenuProps {
  tracks: SubtitleTrack[];
  /** Currently selected track id (`null` = subtitles off). */
  selectedSid: number | null;
  onSelect: (choice: SubtitleChoice) => void;
  onClose: () => void;
  /** Opens the file picker and adds the chosen subtitle file (C3). */
  onAddFile: () => void;
  /** Runs the SubDL search for the loaded playable; rejects with a message. */
  onSearch: (forceRefresh: boolean) => Promise<SubtitleOption[]>;
  /** Downloads a result, adds it to mpv and selects it; rejects with a message. */
  onDownload: (option: SubtitleOption) => Promise<void>;
  /** Why online search is unavailable for this playable, or `null` when it is. */
  searchDisabledReason: string | null;
  /** Current subtitle delay in milliseconds (C4; positive = subtitles shown later). */
  delayMs: number;
  /** Shifts the delay by `deltaMs` (the buttons send ±100 / ±1000). */
  onDelayChange: (deltaMs: number) => void;
  /** Sets the delay back to 0. */
  onDelayReset: () => void;
  /** Global subtitle style (C5); `null` while loading or when unavailable. */
  style: SubtitleStyle | null;
  /** Applies a style change live and persists it globally. */
  onStyleChange: (patch: Partial<SubtitleStyle>) => void;
  /** Restores the default subtitle style. */
  onStyleReset: () => void;
  /** Configured "Primary,Secondary" subtitle languages for the preview. */
  languageSetting: string;
}

const DELAY_LIMIT_MS = 60_000;

const delayStepButton =
  "inline-flex h-8 cursor-pointer items-center justify-center rounded-md border border-white/5 bg-white/[0.04] px-2 text-xs font-medium tabular-nums text-zinc-200 transition-colors hover:border-white/10 hover:bg-white/[0.08] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30 disabled:cursor-default disabled:opacity-40";

/** "+1.0 s" / "−0.5 s" / "0.0 s". */
function formatDelay(ms: number): string {
  if (ms === 0) return "0.0 s";
  return `${ms > 0 ? "+" : "−"}${Math.abs(ms / 1000).toFixed(1)} s`;
}

const actionButton =
  "inline-flex h-9 cursor-pointer items-center justify-center gap-2 rounded-lg border border-white/5 bg-white/[0.03] px-3 text-xs font-medium text-zinc-200 transition-colors hover:border-white/10 hover:bg-white/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30 disabled:cursor-default disabled:opacity-40";

const quietButton =
  "inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-zinc-300 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 disabled:cursor-default disabled:opacity-40";

function errorText(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  return String(err);
}

/**
 * Subtitle panel (C2 + C3 + C4). Dockable side panel: it sits to the right
 * of the stage while the player window shrinks the video stage beside it, so
 * the video stays visible while tracks, delay or files are changed.
 *
 * Two views: the track list (select / Off, delay, add a file, find online)
 * and the SubDL search view. Search state lives here so closing the panel
 * resets it.
 */
export default function SubtitleMenu({
  tracks,
  selectedSid,
  onSelect,
  onClose,
  onAddFile,
  onSearch,
  onDownload,
  searchDisabledReason,
  delayMs,
  onDelayChange,
  onDelayReset,
  style,
  onStyleChange,
  onStyleReset,
  languageSetting,
}: SubtitleMenuProps) {
  const offSelected = selectedSid == null;

  const [view, setView] = useState<"tracks" | "search" | "style">("tracks");
  const [results, setResults] = useState<SubtitleOption[] | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  /** Bumped per search so a superseded response is ignored. */
  const searchGenRef = useRef(0);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  // Esc in the search / style views goes back to the track list instead of
  // closing the panel (capture phase, so the player's window-level Esc handler
  // in the bubble phase does not also close it). Open pickers handle Esc in
  // their own capture listeners first and stop propagation.
  useEffect(() => {
    if (view === "tracks") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // An open colour/font picker handles Esc itself (it closes first).
      if (hasOpenPicker()) return;
      event.preventDefault();
      event.stopPropagation();
      setView("tracks");
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [view]);

  const runSearch = useCallback(
    async (forceRefresh: boolean) => {
      const gen = ++searchGenRef.current;
      setSearching(true);
      setSearchError(null);
      try {
        const list = await onSearch(forceRefresh);
        if (!aliveRef.current || searchGenRef.current !== gen) return;
        setResults(list);
      } catch (err) {
        if (!aliveRef.current || searchGenRef.current !== gen) return;
        setResults(null);
        setSearchError(errorText(err));
      } finally {
        if (aliveRef.current && searchGenRef.current === gen) setSearching(false);
      }
    },
    [onSearch],
  );

  const openSearch = useCallback(() => {
    setView("search");
    if (searchDisabledReason) return;
    if (results === null && !searching) void runSearch(false);
  }, [searchDisabledReason, results, searching, runSearch]);

  const handleDownload = useCallback(
    async (option: SubtitleOption) => {
      if (downloadingId !== null) return;
      setDownloadingId(option.id);
      setSearchError(null);
      try {
        await onDownload(option);
      } catch (err) {
        if (!aliveRef.current) return;
        setSearchError(errorText(err));
      } finally {
        if (aliveRef.current) setDownloadingId(null);
      }
    },
    [downloadingId, onDownload],
  );

  return (
    <div
      data-picker-bounds
      className="absolute bottom-[4.5rem] right-0 top-12 z-20 w-[22rem] overflow-y-auto border-l border-white/5 bg-[#0b0b0c] shadow-[-16px_0_32px_rgba(0,0,0,0.35)]"
    >
      <div className="flex min-h-full w-full flex-col px-4 py-4">
        <div className="mb-3 flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-1">
            {view !== "tracks" && (
              <button
                type="button"
                onClick={() => setView("tracks")}
                aria-label="Back to subtitle tracks"
                title="Back (Esc)"
                className="-ml-1.5 inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-zinc-300 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
              >
                <ArrowLeft className="h-4 w-4" strokeWidth={1.75} />
              </button>
            )}
            <h2 className="flex items-center gap-2 text-[13px] font-medium text-zinc-100">
              {view === "search" ? (
                <Search className="h-4 w-4 text-zinc-400" strokeWidth={1.75} />
              ) : view === "style" ? (
                <Palette className="h-4 w-4 text-zinc-400" strokeWidth={1.75} />
              ) : (
                <Captions className="h-4 w-4 text-zinc-400" strokeWidth={1.75} />
              )}
              {view === "search"
                ? "Find subtitles"
                : view === "style"
                  ? "Subtitle style"
                  : "Subtitles"}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close subtitle menu"
            title="Close (Esc)"
            className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-zinc-300 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
          >
            <X className="h-4 w-4" strokeWidth={1.75} />
          </button>
        </div>

        {view === "tracks" && (
          <>
            <div className="mb-3 grid grid-cols-2 gap-2">
              <button type="button" onClick={onAddFile} className={actionButton}>
                <FilePlus className="h-4 w-4 text-zinc-400" strokeWidth={1.75} />
                Add file…
              </button>
              <button
                type="button"
                onClick={openSearch}
                disabled={!!searchDisabledReason}
                title={searchDisabledReason ?? "Search SubDL for subtitles"}
                className={actionButton}
              >
                <Search className="h-4 w-4 text-zinc-400" strokeWidth={1.75} />
                Find subtitles
              </button>
            </div>

            {tracks.length === 0 && (
              <p className="mb-3 rounded-lg border border-white/5 bg-white/[0.03] px-3 py-3 text-xs text-zinc-400">
                No subtitle tracks for this video.
              </p>
            )}

            <div
              role="listbox"
              aria-label="Subtitle tracks"
              aria-activedescendant={
                selectedSid != null ? `subtitle-track-${selectedSid}` : "subtitle-track-off"
              }
              className="flex flex-col gap-1"
            >
              {tracks.map((track) => {
                const selected = selectedSid === track.id;
                return (
                  <button
                    key={track.id}
                    id={`subtitle-track-${track.id}`}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onClick={() => onSelect(track.id)}
                    className={cn(
                      "flex w-full cursor-pointer items-center gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30",
                      selected
                        ? "border-emerald-500/40 bg-emerald-500/10"
                        : "border-white/5 bg-white/[0.03] hover:border-white/10 hover:bg-white/[0.06]",
                    )}
                  >
                    <span className="min-w-0 flex-1">
                      <span
                        className={cn(
                          "block truncate text-[13px] font-medium",
                          selected ? "text-emerald-200" : "text-zinc-100",
                        )}
                      >
                        {track.name}
                      </span>
                      <span className="mt-0.5 block truncate text-[11px] text-zinc-400">
                        {track.detail}
                      </span>
                    </span>
                    {selected && (
                      <Check className="h-4 w-4 shrink-0 text-emerald-400" strokeWidth={2} />
                    )}
                  </button>
                );
              })}

              <button
                id="subtitle-track-off"
                type="button"
                role="option"
                aria-selected={offSelected}
                onClick={() => onSelect("no")}
                className={cn(
                  "flex w-full cursor-pointer items-center gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30",
                  offSelected
                    ? "border-emerald-500/40 bg-emerald-500/10"
                    : "border-white/5 bg-white/[0.03] hover:border-white/10 hover:bg-white/[0.06]",
                )}
              >
                <span className="min-w-0 flex-1">
                  <span
                    className={cn(
                      "block truncate text-[13px] font-medium",
                      offSelected ? "text-emerald-200" : "text-zinc-100",
                    )}
                  >
                    Off
                  </span>
                  <span className="mt-0.5 block truncate text-[11px] text-zinc-400">
                    Hide subtitles
                  </span>
                </span>
                {offSelected && (
                  <Check className="h-4 w-4 shrink-0 text-emerald-400" strokeWidth={2} />
                )}
              </button>
            </div>

            <div className="mt-4 rounded-lg border border-white/5 bg-white/[0.03] px-3 py-2.5">
              <div className="mb-2 flex items-center justify-between gap-3">
                <span className="text-[13px] font-medium text-zinc-100">Subtitle delay</span>
                <button
                  type="button"
                  onClick={onDelayReset}
                  disabled={delayMs === 0}
                  title="Reset the subtitle delay"
                  className={cn(quietButton, "h-7 px-2")}
                >
                  Reset
                </button>
              </div>
              <div className="flex items-center justify-between gap-1.5">
                <button
                  type="button"
                  onClick={() => onDelayChange(-1000)}
                  disabled={delayMs <= -DELAY_LIMIT_MS}
                  title="Show subtitles 1 second earlier"
                  className={delayStepButton}
                >
                  −1 s
                </button>
                <button
                  type="button"
                  onClick={() => onDelayChange(-100)}
                  disabled={delayMs <= -DELAY_LIMIT_MS}
                  title="Show subtitles 0.1 second earlier"
                  className={delayStepButton}
                >
                  −0.1 s
                </button>
                <span
                  aria-live="polite"
                  className="min-w-0 flex-1 text-center text-[13px] font-medium tabular-nums text-zinc-100"
                >
                  {formatDelay(delayMs)}
                </span>
                <button
                  type="button"
                  onClick={() => onDelayChange(100)}
                  disabled={delayMs >= DELAY_LIMIT_MS}
                  title="Show subtitles 0.1 second later"
                  className={delayStepButton}
                >
                  +0.1 s
                </button>
                <button
                  type="button"
                  onClick={() => onDelayChange(1000)}
                  disabled={delayMs >= DELAY_LIMIT_MS}
                  title="Show subtitles 1 second later"
                  className={delayStepButton}
                >
                  +1 s
                </button>
              </div>
              <p className="mt-2 text-[11px] text-zinc-500">
                Positive values show subtitles later. Saved for this video.
              </p>
            </div>

            <button
              type="button"
              onClick={() => setView("style")}
              className="mt-3 flex w-full cursor-pointer items-center gap-3 rounded-lg border border-white/5 bg-white/[0.03] px-3 py-2.5 text-left transition-colors hover:border-white/10 hover:bg-white/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30"
            >
              <Palette className="h-4 w-4 shrink-0 text-zinc-400" strokeWidth={1.75} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium text-zinc-100">
                  Subtitle style
                </span>
                <span className="mt-0.5 block truncate text-[11px] text-zinc-400">
                  Font, weight, size, colours, outline, position
                </span>
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-zinc-500" strokeWidth={1.75} />
            </button>

            <p className="mt-auto pt-4 text-[11px] text-zinc-500">
              Press C to cycle subtitles · Esc to close
            </p>
          </>
        )}

        {view === "style" && (
          <>
            {style ? (
              <SubtitleStyleControls
                compact
                value={style}
                onChange={onStyleChange}
                onReset={onStyleReset}
                languageSetting={languageSetting}
              />
            ) : (
              <p className="flex items-center gap-2 px-1 py-3 text-xs text-zinc-400">
                <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.75} />
                Loading subtitle style…
              </p>
            )}
            <p className="mt-auto pt-4 text-[11px] text-zinc-500">
              Changes apply live and are saved for every video.
            </p>
          </>
        )}

        {view === "search" && (
          <>
            <div className="mb-3 flex items-center justify-between gap-3">
              <p className="min-w-0 truncate text-xs text-zinc-400">
                {searchDisabledReason ?? "Results from SubDL for this video."}
              </p>
              {!searchDisabledReason && (
                <button
                  type="button"
                  onClick={() => void runSearch(true)}
                  disabled={searching}
                  title="Search SubDL again (ignore the cache)"
                  className={cn(quietButton, "shrink-0 border border-white/5 bg-white/[0.03]")}
                >
                  <RefreshCw
                    className={cn("h-3.5 w-3.5", searching && "animate-spin")}
                    strokeWidth={1.75}
                  />
                  Refresh
                </button>
              )}
            </div>

            {searchDisabledReason ? (
              <p className="rounded-lg border border-white/5 bg-white/[0.03] px-3 py-3 text-xs text-zinc-400">
                {searchDisabledReason}
              </p>
            ) : searching && results === null ? (
              <p className="flex items-center gap-2 px-1 py-3 text-xs text-zinc-400">
                <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.75} />
                Searching SubDL…
              </p>
            ) : searchError ? (
              <p className="break-words rounded-lg border border-red-500/25 bg-red-500/[0.07] px-3 py-3 text-xs text-red-200">
                {searchError}
              </p>
            ) : results !== null && results.length === 0 ? (
              <p className="rounded-lg border border-white/5 bg-white/[0.03] px-3 py-3 text-xs text-zinc-400">
                No subtitles found for this video.
              </p>
            ) : results !== null ? (
              <div className="flex flex-col gap-1">
                {results.map((sub, idx) => {
                  const downloading = downloadingId === sub.id;
                  return (
                    <div
                      key={sub.id}
                      className="flex items-center gap-3 rounded-lg border border-white/5 bg-white/[0.03] px-3 py-2.5"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                          <span className="truncate text-[13px] font-medium text-zinc-100">
                            {sub.language}
                          </span>
                          {idx === 0 && (
                            <span className="shrink-0 rounded border border-emerald-500/25 bg-emerald-500/10 px-1.5 py-px text-[10px] font-medium text-emerald-300">
                              Best match
                            </span>
                          )}
                          {sub.is_hi && (
                            <span className="shrink-0 rounded border border-white/10 px-1.5 py-px text-[10px] font-medium text-zinc-400">
                              HI
                            </span>
                          )}
                        </span>
                        <span className="mt-0.5 block truncate text-[11px] text-zinc-400">
                          {sub.release_name}
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleDownload(sub)}
                        disabled={downloadingId !== null}
                        title={`Download and play this ${sub.language} subtitle`}
                        className={cn(
                          quietButton,
                          "shrink-0 border border-white/10 bg-white/[0.04] text-zinc-100 hover:border-white/20",
                        )}
                      >
                        {downloading ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.75} />
                        ) : (
                          <Download className="h-3.5 w-3.5" strokeWidth={1.75} />
                        )}
                        {downloading ? "Downloading…" : "Download"}
                      </button>
                    </div>
                  );
                })}
              </div>
            ) : null}

            <p className="mt-auto pt-4 text-[11px] text-zinc-500">
              Powered by SubDL · Languages are configured in Settings
            </p>
          </>
        )}
      </div>
    </div>
  );
}
