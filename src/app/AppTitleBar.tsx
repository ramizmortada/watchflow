import type { Dispatch, RefObject, SetStateAction } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { openUrl } from "@tauri-apps/plugin-opener";
import { check, type Update } from "@tauri-apps/plugin-updater";
import {
  Check,
  ChevronDown,
  Copy,
  Download,
  Loader2,
  Minus,
  RefreshCw,
  Square,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip";
import { GITHUB_RELEASES_URL, type GitHubDownloadStats } from "@/lib/github";
import { cn } from "@/lib/utils";
import type { ProfileInfo, ProfilesManifest } from "@/types";

interface AppTitleBarProps {
  appVersion: string;
  downloadStats: GitHubDownloadStats | null;
  profilesManifest: ProfilesManifest | undefined;
  activeProfile: ProfileInfo | null;
  profileMenuOpen: boolean;
  setProfileMenuOpen: Dispatch<SetStateAction<boolean>>;
  profileMenuRef: RefObject<HTMLDivElement | null>;
  handleSwitchProfile: (profileId: string) => Promise<void>;
  setAddProfileOpen: Dispatch<SetStateAction<boolean>>;
  availableUpdate: Update | null;
  setUpdateDialogOpen: Dispatch<SetStateAction<boolean>>;
  checkingUpdate: boolean;
  setCheckingUpdate: Dispatch<SetStateAction<boolean>>;
  setUpdateUpToDateFlash: Dispatch<SetStateAction<boolean>>;
  updateUpToDateFlash: boolean;
  setAvailableUpdate: Dispatch<SetStateAction<Update | null>>;
  appWindow: ReturnType<typeof getCurrentWindow>;
  isMaximized: boolean;
}

export function AppTitleBar({
  appVersion,
  downloadStats,
  profilesManifest,
  activeProfile,
  profileMenuOpen,
  setProfileMenuOpen,
  profileMenuRef,
  handleSwitchProfile,
  setAddProfileOpen,
  availableUpdate,
  setUpdateDialogOpen,
  checkingUpdate,
  setCheckingUpdate,
  setUpdateUpToDateFlash,
  updateUpToDateFlash,
  setAvailableUpdate,
  appWindow,
  isMaximized,
}: AppTitleBarProps) {
  return (
    <div
      data-tauri-drag-region
      className="flex h-10 shrink-0 select-none items-center justify-between gap-4 border-b border-[hsl(var(--border))] bg-[hsl(var(--sidebar))] pl-4 pr-2"
    >
      <div
        data-tauri-drag-region
        className="flex min-w-0 items-center gap-3"
      >
        <img
          src="/full-logo.svg"
          alt="Watchflow"
          draggable={false}
          data-tauri-drag-region
          className="h-4 w-auto shrink-0 select-none"
        />
        {(appVersion || downloadStats) && (
          <div className="inline-flex h-6 shrink-0 items-center overflow-hidden rounded-md border border-[hsl(var(--border))] bg-white/[0.03] text-[11px] leading-none text-[hsl(var(--muted-foreground))]">
            {appVersion && (
              <span
                data-tauri-drag-region
                className="flex h-full items-center px-2.5 font-mono font-medium tabular-nums"
              >
                v{appVersion}
              </span>
            )}
            {appVersion && downloadStats && (
              <span
                aria-hidden="true"
                className="h-3.5 w-px shrink-0 bg-[hsl(var(--border))]"
              />
            )}
            {downloadStats && (
              <Tooltip
                content={`${downloadStats.installers.toLocaleString()} installer downloads across ${downloadStats.releases} GitHub releases`}
                side="bottom"
                className="h-full"
              >
                <button
                  type="button"
                  onClick={() => openUrl(GITHUB_RELEASES_URL).catch(() => {})}
                  aria-label="Open GitHub releases"
                  className="inline-flex h-full items-center gap-1.5 px-2 font-mono font-medium transition-colors hover:bg-white/[0.06] hover:text-[hsl(var(--foreground))] cursor-pointer"
                >
                  <Download className="h-3 w-3 shrink-0" strokeWidth={1.75} />
                  <span className="tabular-nums">
                    {downloadStats.installers.toLocaleString()}
                  </span>
                </button>
              </Tooltip>
            )}
          </div>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-2.5">
        {profilesManifest && (
          <div ref={profileMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setProfileMenuOpen((v) => !v)}
              className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border border-[hsl(var(--border))] bg-white/[0.03] px-2.5 text-[11px] leading-none text-[hsl(var(--muted-foreground))] transition-colors hover:bg-white/[0.07] hover:text-[hsl(var(--foreground))] cursor-pointer"
              title="Switch profile"
            >
              <Users className="h-3 w-3 shrink-0" strokeWidth={1.75} />
              <span className="max-w-[110px] truncate font-medium text-[hsl(var(--foreground))]">
                {activeProfile?.name ?? "Default"}
              </span>
              <ChevronDown className="h-3 w-3 shrink-0 opacity-70" />
            </button>

            {profileMenuOpen && (
              <div className="absolute right-0 top-full z-50 mt-1.5 w-56 overflow-hidden rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] shadow-xl">
                <div className="border-b border-[hsl(var(--border))] px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                  Profiles
                </div>
                <div className="max-h-60 overflow-y-auto py-1">
                  {profilesManifest.profiles.map((p) => {
                    const isActive = p.id === profilesManifest.active_profile_id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => handleSwitchProfile(p.id)}
                        className={cn(
                          "flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs transition-colors cursor-pointer",
                          isActive
                            ? "bg-white/[0.06] font-medium text-[hsl(var(--foreground))]"
                            : "text-[hsl(var(--muted-foreground))] hover:bg-white/[0.04] hover:text-[hsl(var(--foreground))]",
                        )}
                      >
                        <span className="truncate">{p.name}</span>
                        {isActive && <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />}
                      </button>
                    );
                  })}
                </div>
                <div className="border-t border-[hsl(var(--border))] p-1">
                  <button
                    type="button"
                    onClick={() => {
                      setProfileMenuOpen(false);
                      setAddProfileOpen(true);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-[hsl(var(--foreground))] transition-colors hover:bg-white/[0.06] cursor-pointer"
                  >
                    <UserPlus className="h-3.5 w-3.5 text-emerald-400" />
                    Add Profile
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {availableUpdate ? (
          <button
            type="button"
            onClick={() => setUpdateDialogOpen(true)}
            className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border border-[hsl(var(--primary))]/25 bg-[hsl(var(--primary))]/15 px-2.5 text-[11px] font-medium leading-none text-[hsl(var(--primary))] hover:bg-[hsl(var(--primary))]/25 cursor-pointer"
          >
            <Download className="h-3 w-3 shrink-0" strokeWidth={1.75} />
            Update v{availableUpdate.version}
          </button>
        ) : (
          <button
            type="button"
            disabled={checkingUpdate}
            onClick={async () => {
              setCheckingUpdate(true);
              setUpdateUpToDateFlash(false);
              try {
                const upd = await check();
                if (upd) {
                  setAvailableUpdate(upd);
                  setUpdateDialogOpen(true);
                } else {
                  setUpdateUpToDateFlash(true);
                  setTimeout(() => setUpdateUpToDateFlash(false), 3000);
                }
              } catch {
                setUpdateUpToDateFlash(true);
                setTimeout(() => setUpdateUpToDateFlash(false), 3000);
              } finally {
                setCheckingUpdate(false);
              }
            }}
            className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border border-[hsl(var(--border))] bg-white/[0.03] px-2.5 text-[11px] leading-none text-[hsl(var(--muted-foreground))] transition-colors hover:bg-white/[0.07] hover:text-[hsl(var(--foreground))] disabled:opacity-60 cursor-pointer"
          >
            {checkingUpdate ? (
              <>
                <Loader2 className="h-3 w-3 animate-spin shrink-0" />
                Checking...
              </>
            ) : updateUpToDateFlash ? (
              <>
                <span className="h-1.5 w-1.5 rounded-full bg-[#4cc38a]" />
                Up to date
              </>
            ) : (
              <>
                <RefreshCw className="h-3 w-3 shrink-0" strokeWidth={1.75} />
                Check for update
              </>
            )}
          </button>
        )}
        <div className="flex items-center gap-0.5">
          <Tooltip content="Minimize" side="bottom">
            <button
              type="button"
              aria-label="Minimize"
              onClick={() => appWindow.minimize()}
              className="flex h-7 w-9 items-center justify-center rounded-md text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] cursor-pointer"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
          </Tooltip>
          <Tooltip content={isMaximized ? "Restore" : "Maximize"} side="bottom">
            <button
              type="button"
              aria-label={isMaximized ? "Restore" : "Maximize"}
              onClick={() => appWindow.toggleMaximize()}
              className="flex h-7 w-9 items-center justify-center rounded-md text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] cursor-pointer"
            >
              {isMaximized ? (
                <Copy className="h-3 w-3 -scale-x-100" />
              ) : (
                <Square className="h-3 w-3" />
              )}
            </button>
          </Tooltip>
          <Tooltip content="Close" side="bottom">
            <button
              type="button"
              aria-label="Close"
              onClick={() => appWindow.close()}
              className="flex h-7 w-9 items-center justify-center rounded-md text-[hsl(var(--muted-foreground))] hover:bg-red-500/80 hover:text-white cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </Tooltip>
        </div>
      </div>
    </div>
  );
}
