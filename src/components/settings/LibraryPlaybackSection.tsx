import { PlaySquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { DetectedPlayer } from "@/types";
import type {
  SettingsDraft,
  SettingsDraftUpdate,
} from "./settingsDraft";

type LibraryPlaybackDraft = Pick<
  SettingsDraft,
  | "playerMode"
  | "playerPath"
  | "autoApplyFolderPosters"
  | "showMoodFilter"
  | "autoNotifyUpNext"
>;

export interface LibraryPlaybackStartup {
  enabled: boolean;
  toggling: boolean;
  onToggle: () => void | Promise<void>;
}

export interface LibraryPlaybackSectionProps {
  playback: LibraryPlaybackDraft;
  update: (update: SettingsDraftUpdate) => void;
  detectedPlayers: DetectedPlayer[];
  onPickPlayer: () => void;
  launchAtStartup: LibraryPlaybackStartup;
}

/** Playback settings section: player choice and playback toggles. */
export function LibraryPlaybackSection({
  playback,
  update,
  detectedPlayers,
  onPickPlayer,
  launchAtStartup,
}: LibraryPlaybackSectionProps) {
  const { playerMode, playerPath, autoApplyFolderPosters, showMoodFilter, autoNotifyUpNext } =
    playback;

  return (
      <div id="settings-playback" className="scroll-mt-6 space-y-6">
          <div className="space-y-1">
            <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
              <PlaySquare className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
              Playback
            </h2>
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              Default video player and playback options.
            </p>
          </div>

        <div className="space-y-2">
          <label className="flex items-center gap-2 text-sm font-medium">
            <PlaySquare className="h-4 w-4 text-[hsl(var(--muted-foreground))]" strokeWidth={1.5} />
            Video Player
          </label>
          <div className="flex flex-wrap gap-1.5">
            <Button
              type="button"
              size="sm"
              variant={playerMode === "builtin" ? "default" : "outline"}
              onClick={() => update({ playerMode: "builtin" })}
            >
              Built-in
              <span
                className={
                  playerMode === "builtin"
                    ? "ml-0.5 rounded bg-[hsl(var(--primary))]/20 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide"
                    : "ml-0.5 rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[hsl(var(--muted-foreground))]"
                }
              >
                Beta
              </span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant={playerMode === "external" && playerPath === "" ? "default" : "outline"}
              onClick={() => {
                update({ playerPath: "", playerMode: "external" });
              }}
            >
              System Default
            </Button>
            {detectedPlayers.map((p) => (
              <Button
                key={p.path}
                type="button"
                size="sm"
                variant={
                  playerMode === "external" && playerPath === p.path ? "default" : "outline"
                }
                onClick={() => {
                  update({ playerPath: p.path, playerMode: "external" });
                }}
              >
                {p.name}
              </Button>
            ))}
          </div>
          <div className="flex gap-2">
            <Input
              value={playerPath}
              onChange={(e) => {
                update({ playerPath: e.target.value, playerMode: "external" });
              }}
              placeholder="Leave empty for Windows default player, or browse for an .exe..."
              className={playerMode === "builtin" ? "opacity-60" : undefined}
            />
            <Button type="button" variant="outline" onClick={onPickPlayer}>
              Browse...
            </Button>
          </div>
          <p className="text-xs text-[hsl(var(--muted-foreground))]">
            {playerMode === "builtin"
              ? "Videos and streams open in Watchflow's own player window. The external player above is only used as a fallback."
              : "Leave empty to open videos with your system default player, or pick an installed player above."}
          </p>
        </div>

        <div
          role="switch"
          aria-checked={autoApplyFolderPosters}
          tabIndex={0}
          onClick={() => update((draft) => ({ autoApplyFolderPosters: !draft.autoApplyFolderPosters }))}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              update((draft) => ({ autoApplyFolderPosters: !draft.autoApplyFolderPosters }));
            }
          }}
          className="flex items-center justify-between gap-4 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-3.5 cursor-pointer"
        >
          <div className="space-y-0.5">
            <div className="text-sm font-medium">
              Automatically apply TMDB posters to Windows folders
            </div>
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              During scanning, matching, or changing a poster, saves an HD poster.jpg and renders up to 1024px folder thumbnails in Windows Explorer (falling back to a 256×256 poster.ico if needed).
            </p>
          </div>
          <span
            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
              autoApplyFolderPosters
                ? "bg-[hsl(var(--primary))]"
                : "bg-zinc-700"
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                autoApplyFolderPosters ? "translate-x-4" : "translate-x-0.5"
              }`}
            />
          </span>
        </div>

        <div
          role="switch"
          aria-checked={showMoodFilter}
          tabIndex={0}
          onClick={() => update((draft) => ({ showMoodFilter: !draft.showMoodFilter }))}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              update((draft) => ({ showMoodFilter: !draft.showMoodFilter }));
            }
          }}
          className="flex items-center justify-between gap-4 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-3.5 cursor-pointer"
        >
          <div className="space-y-0.5">
            <div className="text-sm font-medium">
              Show Mood Filter
            </div>
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              Optional legacy 4-mood filter (Light, Heavy, Intense, Curious). Off by default in favor of 5-tier ratings and Custom Lists.
            </p>
          </div>
          <span
            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
              showMoodFilter
                ? "bg-[hsl(var(--primary))]"
                : "bg-zinc-700"
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                showMoodFilter ? "translate-x-4" : "translate-x-0.5"
              }`}
            />
          </span>
        </div>

        <div
          role="switch"
          aria-checked={autoNotifyUpNext}
          tabIndex={0}
          onClick={() => update((draft) => ({ autoNotifyUpNext: !draft.autoNotifyUpNext }))}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              update((draft) => ({ autoNotifyUpNext: !draft.autoNotifyUpNext }));
            }
          }}
          className="flex items-center justify-between gap-4 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-3.5 cursor-pointer"
        >
          <div className="space-y-0.5">
            <div className="text-sm font-medium">
              Auto-notify when priority is Up Next
            </div>
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              Automatically add titles marked as Up Next priority to Notifying release alerts.
            </p>
          </div>
          <span
            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
              autoNotifyUpNext
                ? "bg-[hsl(var(--primary))]"
                : "bg-zinc-700"
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                autoNotifyUpNext ? "translate-x-4" : "translate-x-0.5"
              }`}
            />
          </span>
        </div>

        <div
          role="switch"
          aria-checked={launchAtStartup.enabled}
          tabIndex={0}
          onClick={async () => {
            await launchAtStartup.onToggle();
          }}
          onKeyDown={async (e) => {
            if ((e.key === "Enter" || e.key === " ") && !launchAtStartup.toggling) {
              e.preventDefault();
              await launchAtStartup.onToggle();
            }
          }}
          className="flex items-center justify-between gap-4 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-3.5 cursor-pointer"
        >
          <div className="space-y-0.5">
            <div className="text-sm font-medium">
              Open Watchflow at Windows startup
            </div>
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              Automatically start Watchflow when you sign in to Windows so background release checks can send desktop notifications.
            </p>
          </div>
          <span
            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
              launchAtStartup.enabled ? "bg-[hsl(var(--primary))]" : "bg-zinc-700"
            } ${launchAtStartup.toggling ? "opacity-50" : ""}`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                launchAtStartup.enabled ? "translate-x-4" : "translate-x-0.5"
              }`}
            />
          </span>
        </div>
        </div>
  );
}
