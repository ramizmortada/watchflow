import type { Dispatch, SetStateAction } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { PlaySquare } from "lucide-react";

import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { DetectedPlayer } from "@/types";

type Setter<T> = Dispatch<SetStateAction<T>>;

export interface LibraryPlaybackSectionProps {
  autoApplyFolderPosters: boolean;
  autoNotifyUpNext: boolean;
  detectedPlayers: DetectedPlayer[];
  handlePickPlayer: () => Promise<void>;
  launchAtStartup: boolean;
  playerMode: "builtin" | "external";
  playerPath: string;
  queryClient: QueryClient;
  setAutoApplyFolderPosters: Setter<boolean>;
  setAutoNotifyUpNext: Setter<boolean>;
  setMessage: Setter<string | null>;
  setPlayerMode: Setter<"builtin" | "external">;
  setPlayerPath: Setter<string>;
  setShowMoodFilter: Setter<boolean>;
  setTogglingStartup: Setter<boolean>;
  showMoodFilter: boolean;
  togglingStartup: boolean;
}

/**
 * "Library & Playback" settings section: default video player, poster
 * auto-apply, mood filter, up-next notify, and launch-at-startup toggles.
 * All state and queries stay owned by `SettingsView`.
 */
export function LibraryPlaybackSection({
  autoApplyFolderPosters,
  autoNotifyUpNext,
  detectedPlayers,
  handlePickPlayer,
  launchAtStartup,
  playerMode,
  playerPath,
  queryClient,
  setAutoApplyFolderPosters,
  setAutoNotifyUpNext,
  setMessage,
  setPlayerMode,
  setPlayerPath,
  setShowMoodFilter,
  setTogglingStartup,
  showMoodFilter,
  togglingStartup,
}: LibraryPlaybackSectionProps) {
  return (
      <div id="settings-playback" className="scroll-mt-6 space-y-6">
          <div className="space-y-1">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">Library &amp; Playback</h2>
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              Folder icons and default video player.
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
              onClick={() => setPlayerMode("builtin")}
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
                setPlayerPath("");
                setPlayerMode("external");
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
                  setPlayerPath(p.path);
                  setPlayerMode("external");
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
                setPlayerPath(e.target.value);
                setPlayerMode("external");
              }}
              placeholder="Leave empty for Windows default player, or browse for an .exe..."
              className={playerMode === "builtin" ? "opacity-60" : undefined}
            />
            <Button type="button" variant="outline" onClick={handlePickPlayer}>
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
          onClick={() => setAutoApplyFolderPosters((v) => !v)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              setAutoApplyFolderPosters((v) => !v);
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
          onClick={() => setShowMoodFilter((v) => !v)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              setShowMoodFilter((v) => !v);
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
          onClick={() => setAutoNotifyUpNext((v) => !v)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              setAutoNotifyUpNext((v) => !v);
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
          aria-checked={launchAtStartup}
          tabIndex={0}
          onClick={async () => {
            if (togglingStartup) return;
            const next = !launchAtStartup;
            setTogglingStartup(true);
            try {
              await api.setLaunchAtStartup(next);
              await queryClient.invalidateQueries({
                queryKey: ["launch-at-startup"],
              });
            } catch (err) {
              setMessage(String(err));
            } finally {
              setTogglingStartup(false);
            }
          }}
          onKeyDown={async (e) => {
            if ((e.key === "Enter" || e.key === " ") && !togglingStartup) {
              e.preventDefault();
              const next = !launchAtStartup;
              setTogglingStartup(true);
              try {
                await api.setLaunchAtStartup(next);
                await queryClient.invalidateQueries({
                  queryKey: ["launch-at-startup"],
                });
              } catch (err) {
                setMessage(String(err));
              } finally {
                setTogglingStartup(false);
              }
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
              launchAtStartup ? "bg-[hsl(var(--primary))]" : "bg-zinc-700"
            } ${togglingStartup ? "opacity-50" : ""}`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                launchAtStartup ? "translate-x-4" : "translate-x-0.5"
              }`}
            />
          </span>
        </div>
        </div>
  );
}
