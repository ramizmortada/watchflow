import type { ReactNode } from "react";
import {
  AudioLines,
  Camera,
  Check,
  FastForward,
  FolderOpen,
  Loader2,
  Rewind,
  RotateCcw,
  RotateCw,
  StepBack,
  StepForward,
  SlidersHorizontal,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { AudioTrack } from "@/lib/player/tracks";
import { PLAYER_SPEEDS, formatSpeed } from "@/lib/player/prefs";
import { Tooltip } from "@/components/ui/tooltip";
import PlayerDockedPanel from "./PlayerDockedPanel";

interface PlaybackPanelProps {
  tracks: AudioTrack[];
  /** Currently selected audio track id (`null` = none reported yet). */
  selectedAid: number | null;
  onSelectAudio: (id: number) => void;
  /** Current playback speed multiplier. */
  speed: number;
  onSpeedChange: (speed: number) => void;
  /** Seeks relative to the current position (seconds; negative = back). */
  onSeekBy: (seconds: number) => void;
  /** Steps one frame forward (`1`) or back (`-1`); pauses playback. */
  onFrameStep: (direction: 1 | -1) => void;
  /** Chosen base screenshot folder (D6/D8); empty = the video's folder. */
  screenshotDir: string;
  /** Resolved per-title folder name, e.g. "Movie Screenshots" (D8). */
  screenshotFolderName: string;
  /** Full target folder path when it can be worked out; shown in the tooltip. */
  screenshotFolderPath: string | null;
  /** True while a screenshot is being written. */
  screenshotBusy: boolean;
  /** Whether the next capture burns in the active subtitles. */
  screenshotWithSubtitles: boolean;
  onScreenshotWithSubtitlesChange: (withSubtitles: boolean) => void;
  onTakeScreenshot: () => void;
  onChooseScreenshotDir: () => void;
  onResetScreenshotDir: () => void;
  disabled: boolean;
  onClose: () => void;
}

const seekButton =
  "inline-flex h-9 w-full cursor-pointer items-center justify-center gap-2 rounded-lg border border-white/5 bg-white/[0.03] px-3 text-xs font-medium tabular-nums text-zinc-200 transition-colors hover:border-white/10 hover:bg-white/[0.06] hover:text-white focus-visible:outline-none disabled:cursor-default disabled:opacity-40 disabled:hover:border-white/5 disabled:hover:bg-white/[0.03] disabled:hover:text-zinc-200";

function SectionLabel({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="mb-2 flex items-center justify-between gap-2">
      <h3 className="text-xs font-medium text-zinc-400">{children}</h3>
      {aside}
    </div>
  );
}

/**
 * Playback docked panel: audio tracks, playback speed, seek shortcuts
 * (5 seconds, 1 minute, one frame) and screenshots. Choosing anything here
 * keeps the panel open, so tracks and positions can be compared while the
 * video stays visible.
 */
export default function PlaybackPanel({
  tracks,
  selectedAid,
  onSelectAudio,
  speed,
  onSpeedChange,
  onSeekBy,
  onFrameStep,
  screenshotDir,
  screenshotFolderName,
  screenshotFolderPath,
  screenshotBusy,
  screenshotWithSubtitles,
  onScreenshotWithSubtitlesChange,
  onTakeScreenshot,
  onChooseScreenshotDir,
  onResetScreenshotDir,
  disabled,
  onClose,
}: PlaybackPanelProps) {
  return (
    <PlayerDockedPanel
      onClose={onClose}
      closeLabel="Close playback panel"
      bodyRole="dialog"
      bodyLabel="Playback"
      header={
        <h2 className="flex min-w-0 items-center gap-2 px-1.5 text-[13px] font-medium text-zinc-100">
          <SlidersHorizontal className="h-4 w-4 shrink-0 text-zinc-400" strokeWidth={1.75} />
          <span className="truncate">Playback</span>
        </h2>
      }
    >
      <SectionLabel>
        <span className="inline-flex items-center gap-2">
          <AudioLines className="h-4 w-4 text-zinc-500" strokeWidth={1.75} />
          Audio tracks
        </span>
      </SectionLabel>

      {tracks.length === 0 ? (
        <p className="rounded-lg border border-white/5 bg-white/[0.03] px-3 py-3 text-xs text-zinc-400">
          No audio tracks for this video.
        </p>
      ) : (
        <div
          role="listbox"
          aria-label="Audio tracks"
          aria-activedescendant={selectedAid != null ? `audio-track-${selectedAid}` : undefined}
          className="flex flex-col gap-1"
        >
          {tracks.map((track) => {
            const selected = selectedAid === track.id;
            return (
              <button
                key={track.id}
                id={`audio-track-${track.id}`}
                type="button"
                role="option"
                aria-selected={selected}
                onClick={() => onSelectAudio(track.id)}
                className={cn(
                  "flex w-full cursor-pointer items-center gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors focus-visible:outline-none",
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
                {selected && <Check className="h-4 w-4 shrink-0 text-emerald-400" strokeWidth={2} />}
              </button>
            );
          })}
        </div>
      )}

      <div className="mt-5">
        <SectionLabel aside={<span className="text-xs font-medium tabular-nums text-zinc-300">{formatSpeed(speed)}×</span>}>
          Playback speed
        </SectionLabel>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Playback speed">
          {PLAYER_SPEEDS.map((preset) => {
            const active = Math.abs(speed - preset) < 0.005;
            return (
              <button
                key={preset}
                type="button"
                onClick={() => onSpeedChange(preset)}
                  disabled={disabled}
                  aria-pressed={active}
                  className={cn(
                    "inline-flex h-8 min-w-12 cursor-pointer items-center justify-center rounded-md border px-2 text-xs font-medium tabular-nums transition-colors focus-visible:outline-none disabled:cursor-default disabled:opacity-40",
                    active
                      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
                      : "border-white/5 bg-white/[0.03] text-zinc-200 hover:border-white/10 hover:bg-white/[0.06] hover:text-white",
                  )}
                >
                  {formatSpeed(preset)}×
                </button>
            );
          })}
        </div>
      </div>

      <div className="mt-5">
        <SectionLabel>Seek</SectionLabel>
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => onSeekBy(-60)}
            disabled={disabled}
            className={seekButton}
          >
            <Rewind className="h-3.5 w-3.5 text-zinc-400" strokeWidth={1.75} />
            -1 min
          </button>
          <button
            type="button"
            onClick={() => onSeekBy(60)}
            disabled={disabled}
            className={seekButton}
          >
            +1 min
            <FastForward className="h-3.5 w-3.5 text-zinc-400" strokeWidth={1.75} />
          </button>
          <button
            type="button"
            onClick={() => onSeekBy(-5)}
            disabled={disabled}
            className={seekButton}
          >
            <RotateCcw className="h-3.5 w-3.5 text-zinc-400" strokeWidth={1.75} />
            -5 s
          </button>
          <button
            type="button"
            onClick={() => onSeekBy(5)}
            disabled={disabled}
            className={seekButton}
          >
            +5 s
            <RotateCw className="h-3.5 w-3.5 text-zinc-400" strokeWidth={1.75} />
          </button>
          <button
            type="button"
            onClick={() => onFrameStep(-1)}
            disabled={disabled}
            className={seekButton}
          >
            <StepBack className="h-3.5 w-3.5 text-zinc-400" strokeWidth={1.75} />
            Prev frame
          </button>
          <button
            type="button"
            onClick={() => onFrameStep(1)}
            disabled={disabled}
            className={seekButton}
          >
            Next frame
            <StepForward className="h-3.5 w-3.5 text-zinc-400" strokeWidth={1.75} />
          </button>
        </div>
        <p className="mt-2 text-[11px] text-zinc-500">Frame steps pause playback.</p>
      </div>

      <div className="mt-5">
        <SectionLabel>Screenshot</SectionLabel>
        <div
          role="group"
          aria-label="Subtitles in screenshot"
          className="mb-2 grid grid-cols-2 gap-1.5"
        >
          {(
            [
              { value: true, label: "With subtitles" },
              { value: false, label: "Without subtitles" },
            ] as const
          ).map(({ value, label }) => {
            const active = screenshotWithSubtitles === value;
            return (
              <button
                key={label}
                type="button"
                onClick={() => onScreenshotWithSubtitlesChange(value)}
                disabled={disabled || screenshotBusy}
                aria-pressed={active}
                className={cn(
                  "inline-flex h-8 min-w-0 cursor-pointer items-center justify-center truncate rounded-md border px-2 text-xs font-medium transition-colors focus-visible:outline-none disabled:cursor-default disabled:opacity-40",
                  active
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
                    : "border-white/5 bg-white/[0.03] text-zinc-200 hover:border-white/10 hover:bg-white/[0.06] hover:text-white",
                )}
              >
                {label}
              </button>
            );
          })}
        </div>
          <button
            type="button"
            onClick={onTakeScreenshot}
            disabled={disabled || screenshotBusy}
            className="inline-flex h-9 w-full cursor-pointer items-center justify-center gap-2 rounded-lg border border-white/10 bg-white/[0.06] px-3 text-xs font-medium text-zinc-100 transition-colors hover:border-white/15 hover:bg-white/[0.1] hover:text-white focus-visible:outline-none disabled:cursor-default disabled:opacity-40 disabled:hover:border-white/10 disabled:hover:bg-white/[0.06] disabled:hover:text-zinc-100"
          >
            {screenshotBusy ? (
              <Loader2 className="h-4 w-4 animate-spin text-zinc-300" strokeWidth={1.75} />
            ) : (
              <Camera className="h-4 w-4 text-zinc-300" strokeWidth={1.75} />
            )}
            {screenshotBusy ? "Saving screenshot…" : "Take screenshot"}
          </button>
        <div className="mt-2 rounded-lg border border-white/5 bg-white/[0.03] p-2.5">
          <div className="flex items-start gap-2">
            <FolderOpen className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-500" strokeWidth={1.75} />
            <div className="min-w-0 flex-1">
              <p className="text-[11px] text-zinc-500">Save to</p>
              <Tooltip
                content={
                  <span className="block max-w-[16rem] whitespace-normal break-all">
                    {screenshotFolderPath ?? screenshotFolderName}
                  </span>
                }
                side="top"
                className="flex w-full min-w-0"
              >
                <p
                  className={cn(
                    "w-full truncate text-xs",
                    screenshotDir || screenshotFolderPath ? "text-zinc-200" : "text-zinc-400",
                  )}
                >
                  {screenshotFolderName}
                </p>
              </Tooltip>
              <p className="mt-0.5 text-[11px] text-zinc-500">
                {screenshotDir
                  ? "Title folder in your chosen location"
                  : screenshotFolderPath
                    ? "Title folder beside the video"
                    : "Choose a folder for stream screenshots"}
              </p>
            </div>
          </div>
          <div className="mt-2 flex items-center gap-1.5">
            <Tooltip
              content="Choose the folder that holds the title's screenshot folder"
              side="top"
              className="flex min-w-0 flex-1"
            >
              <button
                type="button"
                onClick={onChooseScreenshotDir}
                className="inline-flex h-7 w-full cursor-pointer items-center justify-center rounded-md border border-white/10 bg-white/[0.04] px-2 text-[11px] font-medium text-zinc-200 transition-colors hover:border-white/15 hover:bg-white/[0.08] hover:text-white focus-visible:outline-none"
              >
                Choose folder…
              </button>
            </Tooltip>
            {screenshotDir && (
              <Tooltip content="Use the video's folder" side="top">
                <button
                  type="button"
                  onClick={onResetScreenshotDir}
                  className="inline-flex h-7 shrink-0 cursor-pointer items-center justify-center rounded-md px-2 text-[11px] font-medium text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-zinc-200 focus-visible:outline-none"
                >
                  Reset
                </button>
              </Tooltip>
            )}
          </div>
        </div>
      </div>

      <p className="mt-auto pt-4 text-[11px] text-zinc-500">
        Press V to toggle this panel · Esc to close
      </p>
    </PlayerDockedPanel>
  );
}
