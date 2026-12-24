import { useEffect, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useQueryClient } from "@tanstack/react-query";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Film,
  FolderPlus,
  KeyRound,
  Loader2,
  Plug,
  Sparkles,
  Subtitles,
  Trash2,
  Tv,
  User,
  X,
} from "lucide-react";
import { api } from "@/lib/api";
import { Tooltip } from "@/components/ui/tooltip";
import type {
  AppSettings,
  ProfileInfo,
  ScanResult,
  StremioAddonConfig,
  WatchedFolder,
} from "@/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";

interface OnboardingDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activeProfile: ProfileInfo | null;
  settings: AppSettings | null;
  folders: WatchedFolder[];
  onStartScan: (mediaType?: "movie" | "tv") => Promise<ScanResult | null>;
  onMarkCompleted: (profileId: string) => void;
}

const STEPS = [
  { id: 0, label: "Profile", Icon: User },
  { id: 1, label: "Folders", Icon: FolderPlus },
  { id: 2, label: "TMDB Key", Icon: KeyRound },
  { id: 3, label: "Add-ons", Icon: Sparkles },
] as const;

const SUBTITLE_LANG_CHOICES = [
  "Arabic",
  "English",
  "Spanish",
  "French",
  "German",
  "Italian",
  "Portuguese",
  "Turkish",
  "Dutch",
  "Russian",
  "Japanese",
  "Korean",
  "Chinese",
] as const;

export function OnboardingDialog({
  open,
  onOpenChange,
  activeProfile,
  settings,
  folders,
  onStartScan,
  onMarkCompleted,
}: OnboardingDialogProps) {
  const queryClient = useQueryClient();
  const [step, setStep] = useState(0);
  const [profileName, setProfileName] = useState("");
  const [tmdbApiKey, setTmdbApiKey] = useState("");
  const [subdlApiKey, setSubdlApiKey] = useState("");
  const [subtitleLanguage, setSubtitleLanguage] = useState("Arabic,English");
  const [autoDownloadSubtitles, setAutoDownloadSubtitles] = useState(false);
  const [geminiApiKey, setGeminiApiKey] = useState("");
  const [stremioAddons, setStremioAddons] = useState<StremioAddonConfig[]>([]);
  const [newStremioUrl, setNewStremioUrl] = useState("");
  const [stremioAdding, setStremioAdding] = useState(false);
  const [stremioStatus, setStremioStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [folderBusy, setFolderBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setStep(0);
    setError(null);
    setNewStremioUrl("");
    setStremioStatus(null);
    setProfileName(activeProfile?.name ?? "Default");
    if (settings) {
      setTmdbApiKey(settings.tmdb_api_key ?? "");
      setSubdlApiKey(settings.subdl_api_key ?? "");
      setSubtitleLanguage(settings.subtitle_language || "Arabic,English");
      setAutoDownloadSubtitles(Boolean(settings.auto_download_subtitles));
      setGeminiApiKey(settings.gemini_api_key ?? "");
      setStremioAddons(settings.stremio_addons ?? []);
    }
  }, [open, activeProfile?.id, activeProfile?.name, settings]);

  if (!open) return null;

  const movieFolders = folders.filter((f) => f.media_hint === "movie");
  const tvFolders = folders.filter((f) => f.media_hint === "tv");

  async function handleAddFolder(hint: "movie" | "tv") {
    setError(null);
    try {
      const selected = await openDialog({
        directory: true,
        multiple: false,
        title: hint === "movie" ? "Select Movies Folder" : "Select TV Shows Folder",
      });
      if (!selected || typeof selected !== "string") return;
      setFolderBusy(true);
      await api.addFolder(selected, hint);
      await queryClient.invalidateQueries({ queryKey: ["folders"] });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setFolderBusy(false);
    }
  }

  async function handleRemoveFolder(folderId: number) {
    setError(null);
    setFolderBusy(true);
    try {
      await api.removeFolder(folderId);
      await queryClient.invalidateQueries({ queryKey: ["folders"] });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setFolderBusy(false);
    }
  }

  function handleSkip() {
    if (activeProfile) {
      onMarkCompleted(activeProfile.id);
    }
    onOpenChange(false);
  }

  async function handleFinish() {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const trimmedName = profileName.trim();
      if (activeProfile && trimmedName && trimmedName !== activeProfile.name) {
        await api.renameProfile(activeProfile.id, trimmedName);
        await queryClient.invalidateQueries({ queryKey: ["profiles"] });
      }

      if (settings) {
        const trimmedTmdb = tmdbApiKey.trim();
        await api.saveSettings({
          ...settings,
          tmdb_api_key: trimmedTmdb,
          use_custom_tmdb_key: Boolean(trimmedTmdb),
          subdl_api_key: subdlApiKey.trim(),
          subtitle_language: subtitleLanguage.trim() || "Arabic,English",
          auto_download_subtitles: autoDownloadSubtitles,
          gemini_api_key: geminiApiKey.trim(),
          stremio_addons: stremioAddons,
        });
        await queryClient.invalidateQueries({ queryKey: ["settings"] });
      }

      if (activeProfile) {
        onMarkCompleted(activeProfile.id);
      }
      onOpenChange(false);

      if (folders.length > 0) {
        onStartScan().catch(() => {});
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm animate-in fade-in duration-150"
      onClick={handleSkip}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between rounded-t-2xl border-b border-[hsl(var(--border))] px-6 py-4">
          <div className="space-y-0.5">
            <h2 className="text-base font-semibold text-[hsl(var(--foreground))]">
              Welcome to Watchflow
            </h2>
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              Quick setup for{" "}
              <span className="font-medium text-[hsl(var(--foreground))]">
                {profileName.trim() || activeProfile?.name || "your profile"}
              </span>{" "}
              — every step is optional and editable later in Settings.
            </p>
          </div>
          <button
            type="button"
            onClick={handleSkip}
            className="rounded-lg p-1.5 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))] hover:text-[hsl(var(--foreground))] cursor-pointer"
            aria-label="Close setup guide"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Stepper */}
        <div className="grid grid-cols-4 gap-2 border-b border-[hsl(var(--border))] bg-[hsl(var(--background))]/40 px-6 py-2.5">
          {STEPS.map(({ id, label, Icon }) => {
            const active = step === id;
            const done = step > id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setStep(id)}
                className={cn(
                  "flex items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium transition-colors cursor-pointer",
                  active
                    ? "bg-[hsl(var(--primary))]/15 text-[hsl(var(--primary))] border border-[hsl(var(--primary))]/30"
                    : done
                      ? "text-emerald-400 hover:bg-white/[0.04]"
                      : "text-[hsl(var(--muted-foreground))] hover:bg-white/[0.04]",
                )}
              >
                {done ? (
                  <Check className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                )}
                <span>{label}</span>
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div className="px-6 py-5 space-y-4">
          {error && (
            <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
              {error}
            </div>
          )}

          {step === 0 && (
            <div className="space-y-4">
              <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/50 p-4 text-xs leading-relaxed text-[hsl(var(--muted-foreground))] space-y-1.5">
                <p className="font-medium text-[hsl(var(--foreground))]">
                  Your local media hub & watch tracker
                </p>
                <p>
                  Watchflow organizes your local Movies and TV Shows, tracks episodes and watch progress, lets you stream or download from built-in providers, and keeps each profile's library separate.
                </p>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[hsl(var(--foreground))]">
                  Profile Name
                </label>
                <Input
                  value={profileName}
                  onChange={(e) => setProfileName(e.target.value)}
                  placeholder="e.g. Ramiz, Family, Guest"
                  maxLength={40}
                />
                <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                  You can switch or add more profiles anytime from the top-right profile menu.
                </p>
              </div>
            </div>
          )}

          {step === 1 && (
            <div className="space-y-4">
              <p className="text-xs leading-relaxed text-[hsl(var(--muted-foreground))]">
                Select your Movies and TV Shows folders. Watchflow indexes your existing files and saves new movie or show downloads into the matching folder.
              </p>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/50 p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 text-xs font-semibold">
                      <Film className="h-3.5 w-3.5 text-amber-400" />
                      Movies Folders
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={folderBusy}
                      onClick={() => handleAddFolder("movie")}
                      className="h-7 text-xs"
                    >
                      <FolderPlus className="h-3 w-3" />
                      Add
                    </Button>
                  </div>
                  {movieFolders.length === 0 ? (
                    <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                      No movies folders added yet.
                    </p>
                  ) : (
                    <div className="space-y-1.5">
                      {movieFolders.map((f) => (
                        <div
                          key={f.id}
                          className="flex items-center justify-between gap-2 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-2.5 py-1.5 text-[11px]"
                        >
                          <Tooltip content={f.path} side="top" className="min-w-0" multiline>
                            <span className="block truncate">{f.path}</span>
                          </Tooltip>
                          <button
                            type="button"
                            onClick={() => handleRemoveFolder(f.id)}
                            className="shrink-0 text-[hsl(var(--muted-foreground))] hover:text-red-400 cursor-pointer"
                            aria-label="Remove folder"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/50 p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 text-xs font-semibold">
                      <Tv className="h-3.5 w-3.5 text-sky-400" />
                      TV Shows Folders
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={folderBusy}
                      onClick={() => handleAddFolder("tv")}
                      className="h-7 text-xs"
                    >
                      <FolderPlus className="h-3 w-3" />
                      Add
                    </Button>
                  </div>
                  {tvFolders.length === 0 ? (
                    <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                      No TV show folders added yet.
                    </p>
                  ) : (
                    <div className="space-y-1.5">
                      {tvFolders.map((f) => (
                        <div
                          key={f.id}
                          className="flex items-center justify-between gap-2 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-2.5 py-1.5 text-[11px]"
                        >
                          <Tooltip content={f.path} side="top" className="min-w-0" multiline>
                            <span className="block truncate">{f.path}</span>
                          </Tooltip>
                          <button
                            type="button"
                            onClick={() => handleRemoveFolder(f.id)}
                            className="shrink-0 text-[hsl(var(--muted-foreground))] hover:text-red-400 cursor-pointer"
                            aria-label="Remove folder"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-4">
              <div className="rounded-xl border border-amber-500/25 bg-amber-500/10 p-4 text-xs leading-relaxed text-amber-100/90 space-y-2">
                <p className="font-semibold text-amber-200">
                  TMDB Metadata (Optional Personal Key)
                </p>
                <ul className="list-disc space-y-1 pl-4 text-amber-100/80">
                  <li>
                    TMDB search (including Arabic titles), posters, cast, and Discover feeds work out of the box using Watchflow&apos;s rate-limited proxy.
                  </li>
                  <li>
                    Adding your own free TMDB API key gives you a <strong>dedicated personal quota</strong> with no shared rate limits.
                  </li>
                  <li>
                    API keys are shared across all your Watchflow profiles and stay strictly on your device.
                  </li>
                </ul>
                <p className="text-[11px] text-amber-200/75">
                  This product uses the TMDB API but is not endorsed or certified by TMDB.
                </p>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-medium text-[hsl(var(--foreground))]">
                    TMDB API Key (v3 auth or Read Access Token)
                  </label>
                  <a
                    href="https://www.themoviedb.org/settings/api"
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] text-[hsl(var(--primary))] hover:underline"
                  >
                    Get a free TMDB key
                    <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
                <Input
                  type="password"
                  value={tmdbApiKey}
                  onChange={(e) => setTmdbApiKey(e.target.value)}
                  placeholder="Paste your TMDB API key (or skip for now)"
                />
              </div>
            </div>
          )}

          {step === 3 && (() => {
            const parts = subtitleLanguage
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean);
            const primaryLang = parts[0] || "Arabic";
            const secondaryLang = parts[1] || "";
            const updateLangs = (nextPrimary: string, nextSecondary: string) => {
              const list = [nextPrimary];
              if (nextSecondary && nextSecondary !== nextPrimary) {
                list.push(nextSecondary);
              }
              setSubtitleLanguage(list.join(","));
            };
            return (
              <div className="space-y-4">
                <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/50 p-4 space-y-3">
                  <div className="flex items-center gap-1.5 text-xs font-semibold">
                    <Subtitles className="h-3.5 w-3.5 text-sky-400" />
                    Subtitles (Optional)
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label className="block text-[11px] font-medium text-[hsl(var(--muted-foreground))]">
                        Primary Language
                      </label>
                      <Select
                        size="sm"
                        value={primaryLang}
                        onChange={(e) => updateLangs(e.target.value, secondaryLang)}
                        className="w-full"
                        menuClassName="max-h-40"
                      >
                        {SUBTITLE_LANG_CHOICES.map((lang) => (
                          <option key={lang} value={lang}>
                            {lang}
                          </option>
                        ))}
                      </Select>
                    </div>
                    <div className="space-y-1">
                      <label className="block text-[11px] font-medium text-[hsl(var(--muted-foreground))]">
                        Secondary Language
                      </label>
                      <Select
                        size="sm"
                        value={secondaryLang}
                        onChange={(e) => updateLangs(primaryLang, e.target.value)}
                        className="w-full"
                        menuClassName="max-h-40"
                      >
                        <option value="">None</option>
                        {SUBTITLE_LANG_CHOICES.filter((l) => l !== primaryLang).map((lang) => (
                          <option key={lang} value={lang}>
                            {lang}
                          </option>
                        ))}
                      </Select>
                    </div>
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[11px] font-medium text-[hsl(var(--muted-foreground))]">
                      SubDL API Key
                    </label>
                    <Input
                      type="password"
                      value={subdlApiKey}
                      onChange={(e) => setSubdlApiKey(e.target.value)}
                      placeholder="Paste SubDL API key for automatic subtitle downloads"
                      className="h-8 text-xs"
                    />
                  </div>
                  <label className="flex items-center gap-2 text-xs text-[hsl(var(--muted-foreground))] cursor-pointer pt-0.5">
                    <input
                      type="checkbox"
                      checked={autoDownloadSubtitles}
                      onChange={(e) => setAutoDownloadSubtitles(e.target.checked)}
                      className="rounded border-[hsl(var(--border))]"
                    />
                    Auto-download matching subtitles when opening titles
                  </label>
                </div>

                <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/50 p-4 space-y-2.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold">
                    <Plug className="h-3.5 w-3.5 text-fuchsia-400" />
                    Stremio Add-ons (Optional)
                  </div>
                  <div className="flex items-center gap-2">
                    <Input
                      value={newStremioUrl}
                      onChange={(e) => setNewStremioUrl(e.target.value)}
                      placeholder="Paste manifest URL (https://.../manifest.json)"
                      className="h-8 flex-1 text-xs"
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-8 shrink-0"
                      disabled={stremioAdding || !newStremioUrl.trim()}
                      onClick={async () => {
                        setStremioAdding(true);
                        setStremioStatus(null);
                        try {
                          const addon = await api.testStremioAddon(newStremioUrl.trim());
                          setStremioAddons((prev) => [
                            ...prev.filter((a) => a.manifest_url !== addon.manifest_url),
                            addon,
                          ]);
                          setNewStremioUrl("");
                          setStremioStatus({ ok: true, text: `Added "${addon.name}"` });
                        } catch (err) {
                          setStremioStatus({
                            ok: false,
                            text: err instanceof Error ? err.message : String(err),
                          });
                        } finally {
                          setStremioAdding(false);
                        }
                      }}
                    >
                      {stremioAdding && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      Add
                    </Button>
                  </div>
                  {stremioStatus && (
                    <p
                      className={cn(
                        "text-[11px]",
                        stremioStatus.ok ? "text-emerald-400" : "text-red-400",
                      )}
                    >
                      {stremioStatus.text}
                    </p>
                  )}
                  {stremioAddons.length > 0 && (
                    <div className="max-h-24 space-y-1 overflow-y-auto">
                      {stremioAddons.map((addon) => (
                        <div
                          key={addon.manifest_url}
                          className="flex items-center justify-between gap-2 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-2.5 py-1.5 text-[11px]"
                        >
                          <span className="truncate font-medium">{addon.name}</span>
                          <button
                            type="button"
                            onClick={() =>
                              setStremioAddons((prev) =>
                                prev.filter((a) => a.manifest_url !== addon.manifest_url),
                              )
                            }
                            className="shrink-0 text-[hsl(var(--muted-foreground))] hover:text-red-400 cursor-pointer"
                            aria-label="Remove addon"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/50 p-4 space-y-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold">
                    <Sparkles className="h-3.5 w-3.5 text-violet-400" />
                    Gemini AI Advisor (Optional)
                  </div>
                  <Input
                    type="password"
                    value={geminiApiKey}
                    onChange={(e) => setGeminiApiKey(e.target.value)}
                    placeholder="Paste Gemini API key for AI library recommendations"
                    className="h-8 text-xs"
                  />
                </div>

                <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                  You can also configure Torznab indexers or qBittorrent anytime in Settings.
                </p>
              </div>
            );
          })()}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between rounded-b-2xl border-t border-[hsl(var(--border))] px-6 py-3.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={handleSkip}
            disabled={saving}
          >
            Skip for now
          </Button>

          <div className="flex items-center gap-2">
            {step > 0 && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setStep((s) => s - 1)}
                disabled={saving}
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                Back
              </Button>
            )}
            {step < STEPS.length - 1 ? (
              <Button
                type="button"
                size="sm"
                onClick={() => setStep((s) => s + 1)}
              >
                Next
                <ChevronRight className="h-3.5 w-3.5" />
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                onClick={handleFinish}
                disabled={saving}
              >
                {saving ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Check className="h-3.5 w-3.5" />
                )}
                {folders.length > 0 ? "Finish & Scan" : "Finish Setup"}
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
