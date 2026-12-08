import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  Film,
  FolderPlus,
  KeyRound,
  Loader2,
  PlaySquare,
  RefreshCw,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
  Tv,
} from "lucide-react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import type { ScanResult } from "@/types";

interface SettingsViewProps {
  scanTarget: "movie" | "tv" | "all" | null;
  onStartScan: (mediaType?: "movie" | "tv") => Promise<ScanResult | null>;
  onRematchUnmatched: () => Promise<ScanResult | null>;
}

export function SettingsView({
  scanTarget,
  onStartScan,
  onRematchUnmatched,
}: SettingsViewProps) {
  const scanning = scanTarget !== null;
  const queryClient = useQueryClient();

  const { data: settings } = useQuery({
    queryKey: ["settings"],
    queryFn: api.getSettings,
  });

  const { data: folders = [] } = useQuery({
    queryKey: ["folders"],
    queryFn: api.listFolders,
  });

  const [tmdbKey, setTmdbKey] = useState("");
  const [playerPath, setPlayerPath] = useState("");
  const [autoApplyFolderPosters, setAutoApplyFolderPosters] = useState(false);
  const [geminiKey, setGeminiKey] = useState("");
  const [geminiModel, setGeminiModel] = useState("gemini-3.5-flash-lite");
  const [saving, setSaving] = useState(false);
  const [scanResult, setScanResult] = useState<ScanResult | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (settings) {
      setTmdbKey(settings.tmdb_api_key);
      setPlayerPath(settings.player_path);
      setAutoApplyFolderPosters(settings.auto_apply_folder_posters);
      setGeminiKey(settings.gemini_api_key);
      setGeminiModel(
        settings.gemini_model === "gemini-3.5-flash"
          ? "gemini-3.5-flash"
          : "gemini-3.5-flash-lite"
      );
    }
  }, [settings]);

  const movieFolders = folders.filter((f) => f.media_hint === "movie");
  const tvFolders = folders.filter((f) => f.media_hint === "tv");
  const legacyAutoFolders = folders.filter((f) => f.media_hint === "auto");

  async function handleSaveSettings(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setMessage(null);
    try {
      await api.saveSettings({
        tmdb_api_key: tmdbKey,
        player_path: playerPath,
        auto_apply_folder_posters: autoApplyFolderPosters,
        gemini_api_key: geminiKey,
        gemini_model: geminiModel,
      });
      await queryClient.invalidateQueries({ queryKey: ["settings"] });
      setMessage("Settings saved.");
    } finally {
      setSaving(false);
    }
  }

  async function handleAddFolder(hint: "movie" | "tv") {
    const selected = await openDialog({
      directory: true,
      multiple: false,
      title:
        hint === "movie"
          ? "Select Movies Folder"
          : "Select TV Shows Folder",
    });
    if (typeof selected === "string" && selected.trim()) {
      await api.addFolder(selected, hint);
      await queryClient.invalidateQueries({ queryKey: ["folders"] });
    }
  }

  async function handlePickPlayer() {
    const selected = await openDialog({
      directory: false,
      multiple: false,
      title: "Select Video Player Executable (e.g. PotPlayerMini64.exe)",
      filters: [{ name: "Executable", extensions: ["exe"] }],
    });
    if (typeof selected === "string" && selected.trim()) {
      setPlayerPath(selected);
    }
  }

  async function handleRemoveFolder(id: number) {
    await api.removeFolder(id);
    await queryClient.invalidateQueries({ queryKey: ["folders"] });
    await queryClient.invalidateQueries({ queryKey: ["media-list"] });
    await queryClient.invalidateQueries({ queryKey: ["filter-options"] });
  }

  async function handleScan(mediaType?: "movie" | "tv") {
    setScanResult(null);
    const res = await onStartScan(mediaType);
    if (res) {
      setScanResult(res);
    }
  }

  async function handleRematch() {
    setScanResult(null);
    const res = await onRematchUnmatched();
    if (res) {
      setScanResult(res);
    }
  }

  async function handleResetOnly() {
    await api.resetLibrary();
    setScanResult(null);
    await queryClient.invalidateQueries({ queryKey: ["media-list"] });
    await queryClient.invalidateQueries({ queryKey: ["filter-options"] });
    setMessage("Library index cleared.");
  }

  async function handleResetAndRescan() {
    await api.resetLibrary();
    await queryClient.invalidateQueries({ queryKey: ["media-list"] });
    await queryClient.invalidateQueries({ queryKey: ["filter-options"] });
    await handleScan();
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6 pb-12">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Settings & Folders</h1>
        <p className="mt-1 text-sm text-[hsl(var(--muted-foreground))]">
          Keep Movie and TV Show folders separate for accurate TMDB matching and episode grouping.
        </p>
      </div>

      {/* Movie Folders */}
      <section className="rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Film className="h-5 w-5 text-[hsl(var(--primary))]" />
            <div>
              <h2 className="text-base font-semibold">Movie Folders</h2>
              <p className="text-xs text-[hsl(var(--muted-foreground))]">
                All videos inside these folders are scanned strictly as Movies.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => handleScan("movie")}
              disabled={scanning || movieFolders.length === 0}
            >
              {scanTarget === "movie" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              Scan Movies
            </Button>
            <Button variant="secondary" size="sm" onClick={() => handleAddFolder("movie")}>
              <FolderPlus className="h-4 w-4" />
              Add Movie Folder
            </Button>
          </div>
        </div>

        <div className="space-y-2">
          {movieFolders.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[hsl(var(--border))] p-4 text-center text-xs text-[hsl(var(--muted-foreground))]">
              No movie folders added yet.
            </div>
          ) : (
            movieFolders.map((f) => (
              <div
                key={f.id}
                className="flex items-center justify-between gap-3 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-4 py-2.5"
              >
                <p className="truncate text-sm font-medium">{f.path}</p>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => handleRemoveFolder(f.id)}
                  title="Remove folder"
                >
                  <Trash2 className="h-4 w-4 text-red-400" />
                </Button>
              </div>
            ))
          )}
        </div>
      </section>

      {/* TV Show Folders */}
      <section className="rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Tv className="h-5 w-5 text-sky-400" />
            <div>
              <h2 className="text-base font-semibold">TV Show Folders</h2>
              <p className="text-xs text-[hsl(var(--muted-foreground))]">
                Episodes inside subfolders are grouped by show name and matched as TV Series.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => handleScan("tv")}
              disabled={scanning || tvFolders.length === 0}
            >
              {scanTarget === "tv" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              Scan TV Shows
            </Button>
            <Button variant="secondary" size="sm" onClick={() => handleAddFolder("tv")}>
              <FolderPlus className="h-4 w-4" />
              Add TV Folder
            </Button>
          </div>
        </div>

        <div className="space-y-2">
          {tvFolders.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[hsl(var(--border))] p-4 text-center text-xs text-[hsl(var(--muted-foreground))]">
              No TV show folders added yet.
            </div>
          ) : (
            tvFolders.map((f) => (
              <div
                key={f.id}
                className="flex items-center justify-between gap-3 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-4 py-2.5"
              >
                <p className="truncate text-sm font-medium">{f.path}</p>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => handleRemoveFolder(f.id)}
                  title="Remove folder"
                >
                  <Trash2 className="h-4 w-4 text-red-400" />
                </Button>
              </div>
            ))
          )}
        </div>
      </section>

      {/* Legacy Auto Folders (if any from earlier) */}
      {legacyAutoFolders.length > 0 && (
        <section className="rounded-2xl border border-amber-500/30 bg-[hsl(var(--card))] p-5 space-y-3">
          <div>
            <h2 className="text-sm font-semibold text-amber-400">
              Unassigned (Auto-detect) Folders
            </h2>
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              For best accuracy, remove these and re-add them under Movie Folders or TV Show Folders above.
            </p>
          </div>
          <div className="space-y-2">
            {legacyAutoFolders.map((f) => (
              <div
                key={f.id}
                className="flex items-center justify-between gap-3 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-4 py-2.5"
              >
                <p className="truncate text-sm font-medium">{f.path}</p>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => handleRemoveFolder(f.id)}
                  title="Remove folder"
                >
                  <Trash2 className="h-4 w-4 text-red-400" />
                </Button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Global Scan & Reset Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-4">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            onClick={() => handleScan()}
            disabled={scanning || folders.length === 0}
          >
            {scanTarget === "all" ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <RefreshCw className="h-4 w-4" />
            )}
            {scanTarget === "all" ? "Scanning..." : "Scan All Folders"}
          </Button>
          <Button
            variant="secondary"
            onClick={handleRematch}
            disabled={scanning || folders.length === 0}
            title="Re-parse and match only items missing TMDB data"
          >
            <RefreshCw className="h-4 w-4" />
            Re-match Unmatched Only
          </Button>
          <Button
            variant="outline"
            onClick={handleResetOnly}
            disabled={scanning}
            title="Clear indexed items without scanning"
          >
            <Trash2 className="h-4 w-4 text-red-400" />
            Reset Library
          </Button>
          <Button
            variant="outline"
            onClick={handleResetAndRescan}
            disabled={scanning || folders.length === 0}
            title="Clear indexed items and re-scan from scratch"
          >
            <RotateCcw className="h-4 w-4" />
            Reset & Re-scan All
          </Button>
        </div>

        {scanResult && (
          <span className="text-xs text-emerald-400">
            Found {scanResult.files_found} files • {scanResult.new_files} new •{" "}
            {scanResult.tmdb_matched} matched on TMDB
          </span>
        )}
      </div>

      {/* TMDB & PotPlayer */}
      <form
        onSubmit={handleSaveSettings}
        className="rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-6 space-y-5"
      >
        <div className="space-y-2">
          <label className="flex items-center gap-2 text-sm font-medium">
            <KeyRound className="h-4 w-4 text-[hsl(var(--primary))]" />
            TMDB API Key (v3 auth)
          </label>
          <Input
            type="password"
            value={tmdbKey}
            onChange={(e) => setTmdbKey(e.target.value)}
            placeholder="Paste your TMDB API key..."
          />
          <p className="text-xs text-[hsl(var(--muted-foreground))]">
            Used to fetch posters, backdrops, directors, cast, genres, and release years.
          </p>
        </div>

        <div className="space-y-2">
          <label className="flex items-center gap-2 text-sm font-medium">
            <PlaySquare className="h-4 w-4 text-[hsl(var(--primary))]" />
            External Video Player (PotPlayer)
          </label>
          <div className="flex gap-2">
            <Input
              value={playerPath}
              onChange={(e) => setPlayerPath(e.target.value)}
              placeholder="C:\Program Files\DAUM\PotPlayer\PotPlayerMini64.exe"
            />
            <Button type="button" variant="outline" onClick={handlePickPlayer}>
              Browse...
            </Button>
          </div>
          <p className="text-xs text-[hsl(var(--muted-foreground))]">
            If the path isn&apos;t found, Windows will open the file with your default media player.
          </p>
        </div>

        <label className="flex items-start gap-3 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-3.5 cursor-pointer">
          <input
            type="checkbox"
            checked={autoApplyFolderPosters}
            onChange={(e) => setAutoApplyFolderPosters(e.target.checked)}
            className="mt-0.5 h-4 w-4 accent-[hsl(var(--primary))] cursor-pointer"
          />
          <div className="space-y-0.5">
            <div className="text-sm font-medium">
              Automatically apply TMDB posters to Windows folders
            </div>
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              During scanning, matching, or changing a poster, writes a 256×256 lossless poster.ico, HD poster.jpg, and desktop.ini to each movie/show folder (like WinFlow).
            </p>
          </div>
        </label>

        <div className="space-y-3 border-t border-[hsl(var(--border))] pt-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2 space-y-2">
              <label className="flex items-center gap-2 text-sm font-medium">
                <Sparkles className="h-4 w-4 text-sky-400" />
                Gemini API Key (AI Watch Advisor)
              </label>
              <Input
                type="password"
                value={geminiKey}
                onChange={(e) => setGeminiKey(e.target.value)}
                placeholder="Paste your Gemini API key..."
              />
            </div>

            <div className="space-y-2">
              <label className="block text-sm font-medium">Gemini Model</label>
              <Select
                value={geminiModel}
                onChange={(e) => setGeminiModel(e.target.value)}
                className="w-full"
              >
                <option value="gemini-3.5-flash-lite">Gemini 3.5 Flash-Lite (Cheapest)</option>
                <option value="gemini-3.5-flash">Gemini 3.5 Flash</option>
              </Select>
            </div>
          </div>
          <p className="text-xs text-[hsl(var(--muted-foreground))]">
            Used by the AI Watch Advisor sidebar to recommend movies &amp; TV shows from your local library based on your mood.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <Button type="submit" variant="secondary" disabled={saving}>
            <Save className="h-4 w-4" />
            Save Settings
          </Button>
          {message && <span className="text-xs text-emerald-400">{message}</span>}
        </div>
      </form>
    </div>
  );
}
