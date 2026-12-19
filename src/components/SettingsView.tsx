import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getVersion } from "@tauri-apps/api/app";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Film,
  FolderPlus,
  Globe,
  Heart,
  KeyRound,
  Loader2,
  Mail,
  MessageSquare,
  PlaySquare,
  RefreshCw,
  RotateCcw,
  Subtitles,
  Trash2,
  Tv,
} from "lucide-react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Toast } from "@/components/ui/toast";
import { Tooltip } from "@/components/ui/tooltip";
import type { ScanResult } from "@/types";

interface SettingsViewProps {
  scanTarget: "movie" | "tv" | "all" | null;
  onStartScan: (mediaType?: "movie" | "tv") => Promise<ScanResult | null>;
  onRematchUnmatched: () => Promise<ScanResult | null>;
  focusSection?: "qbt" | "yts" | null;
  onFocusedSection?: () => void;
}

const SPEED_PRESET_OPTIONS = [
  { value: 64, label: "64 KB/s" },
  { value: 128, label: "128 KB/s" },
  { value: 256, label: "256 KB/s" },
  { value: 512, label: "512 KB/s" },
  { value: 1024, label: "1 MB/s" },
  { value: 2048, label: "2 MB/s" },
  { value: 5120, label: "5 MB/s" },
  { value: 10240, label: "10 MB/s" },
  { value: 25600, label: "25 MB/s" },
  { value: 0, label: "Unlimited" },
] as const;

function SpeedLimitSelect({
  value,
  onChange,
}: {
  value: number;
  onChange: (val: number) => void;
}) {
  const hasCustom = !SPEED_PRESET_OPTIONS.some((o) => o.value === value);
  return (
    <Select
      size="sm"
      value={String(value)}
      onChange={(e) => onChange(Number(e.target.value) || 0)}
    >
      {hasCustom && <option value={String(value)}>{value} KB/s</option>}
      {SPEED_PRESET_OPTIONS.map((o) => (
        <option key={o.value} value={String(o.value)}>
          {o.label}
        </option>
      ))}
    </Select>
  );
}

export function SettingsView({
  scanTarget,
  onStartScan,
  onRematchUnmatched,
  focusSection,
  onFocusedSection,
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

  const { data: detectedPlayers = [] } = useQuery({
    queryKey: ["detected-players"],
    queryFn: api.detectVideoPlayers,
  });

  const { data: launchAtStartup = false } = useQuery({
    queryKey: ["launch-at-startup"],
    queryFn: api.getLaunchAtStartup,
  });
  const [togglingStartup, setTogglingStartup] = useState(false);

  const [tmdbKey, setTmdbKey] = useState("");
  const [playerPath, setPlayerPath] = useState("");
  const [autoApplyFolderPosters, setAutoApplyFolderPosters] = useState(false);
  const [geminiKey, setGeminiKey] = useState("");
  const [torrentEngine, setTorrentEngine] = useState<"builtin" | "qbittorrent">("builtin");
  const [defaultDownloadDir, setDefaultDownloadDir] = useState("");
  const [dlSpeedLimitKbps, setDlSpeedLimitKbps] = useState<number>(0);
  const [ulSpeedLimitKbps, setUlSpeedLimitKbps] = useState<number>(0);
  const [speedProfile, setSpeedProfile] = useState<"low" | "medium" | "high">("high");
  const [speedLowDlKbps, setSpeedLowDlKbps] = useState<number>(256);
  const [speedLowUlKbps, setSpeedLowUlKbps] = useState<number>(256);
  const [speedMediumDlKbps, setSpeedMediumDlKbps] = useState<number>(2048);
  const [speedMediumUlKbps, setSpeedMediumUlKbps] = useState<number>(2048);
  const [speedHighDlKbps, setSpeedHighDlKbps] = useState<number>(0);
  const [speedHighUlKbps, setSpeedHighUlKbps] = useState<number>(0);
  const [closeToTray, setCloseToTray] = useState<boolean>(true);
  const [torznabUrl, setTorznabUrl] = useState("");
  const [torznabApiKey, setTorznabApiKey] = useState("");
  const [torznabTesting, setTorznabTesting] = useState(false);
  const [torznabTestStatus, setTorznabTestStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [qbtUrl, setQbtUrl] = useState("http://127.0.0.1:8080");
  const [qbtUsername, setQbtUsername] = useState("");
  const [qbtPassword, setQbtPassword] = useState("");
  const [ytsBaseUrl, setYtsBaseUrl] = useState("https://yts.pw");
  const [eztvBaseUrl, setEztvBaseUrl] = useState("https://eztvx.to");
  const [subtitleLanguage, setSubtitleLanguage] = useState("Arabic,English");
  const [autoDownloadSubtitles, setAutoDownloadSubtitles] = useState(false);
  const [subtitleDownloadMode, setSubtitleDownloadMode] = useState<"both" | "fallback">("both");
  const [subdlApiKey, setSubdlApiKey] = useState("");
  const [qbtTesting, setQbtTesting] = useState(false);
  const [qbtTestStatus, setQbtTestStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [migratingQbt, setMigratingQbt] = useState(false);
  const [migrationStatus, setMigrationStatus] = useState<{
    ok: boolean;
    text: string;
    details?: string[];
  } | null>(null);
  const [scanResult, setScanResult] = useState<ScanResult | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const lastSavedJsonRef = useRef<string | null>(null);
  const [appVersion, setAppVersion] = useState<string>("0.1.0");
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [availableUpdate, setAvailableUpdate] = useState<Update | null>(null);
  const [updateStatus, setUpdateStatus] = useState<string | null>(null);
  const [copiedEmail, setCopiedEmail] = useState(false);

  useEffect(() => {
    getVersion()
      .then((v) => setAppVersion(v))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!focusSection) return;
    const id = focusSection === "qbt" ? "settings-qbt" : "settings-yts";
    requestAnimationFrame(() => {
      document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
      onFocusedSection?.();
    });
  }, [focusSection, onFocusedSection]);

  useEffect(() => {
    if (settings) {
      setTmdbKey(settings.tmdb_api_key);
      setPlayerPath(settings.player_path);
      setAutoApplyFolderPosters(settings.auto_apply_folder_posters);
      setGeminiKey(settings.gemini_api_key);
      setTorrentEngine(settings.torrent_engine === "qbittorrent" ? "qbittorrent" : "builtin");
      setDefaultDownloadDir(settings.default_download_dir || "");
      setDlSpeedLimitKbps(settings.dl_speed_limit_kbps ?? 0);
      setUlSpeedLimitKbps(settings.ul_speed_limit_kbps ?? 0);
      setSpeedProfile(
        settings.speed_profile === "low" || settings.speed_profile === "medium"
          ? settings.speed_profile
          : "high",
      );
      setSpeedLowDlKbps(settings.speed_low_dl_kbps ?? 256);
      setSpeedLowUlKbps(settings.speed_low_ul_kbps ?? 256);
      setSpeedMediumDlKbps(settings.speed_medium_dl_kbps ?? 2048);
      setSpeedMediumUlKbps(settings.speed_medium_ul_kbps ?? 2048);
      setSpeedHighDlKbps(settings.speed_high_dl_kbps ?? 0);
      setSpeedHighUlKbps(settings.speed_high_ul_kbps ?? 0);
      setCloseToTray(settings.close_to_tray ?? true);
      setTorznabUrl(settings.torznab_url || "");
      setTorznabApiKey(settings.torznab_api_key || "");
      setQbtUrl(settings.qbt_url || "http://127.0.0.1:8080");
      setQbtUsername(settings.qbt_username || "");
      setQbtPassword(settings.qbt_password || "");
      setYtsBaseUrl(settings.yts_base_url || "https://yts.pw");
      setEztvBaseUrl(settings.eztv_base_url || "https://eztvx.to");
      setSubtitleLanguage(settings.subtitle_language || "Arabic,English");
      setAutoDownloadSubtitles(Boolean(settings.auto_download_subtitles));
      setSubtitleDownloadMode(settings.subtitle_download_mode === "fallback" ? "fallback" : "both");
      setSubdlApiKey(settings.subdl_api_key || "");
      lastSavedJsonRef.current = JSON.stringify({
        tmdb_api_key: settings.tmdb_api_key,
        player_path: settings.player_path,
        auto_apply_folder_posters: settings.auto_apply_folder_posters,
        gemini_api_key: settings.gemini_api_key,
        gemini_model: "gemini-3.5-flash-lite",
        torrent_engine: settings.torrent_engine === "qbittorrent" ? "qbittorrent" : "builtin",
        default_download_dir: settings.default_download_dir || "",
        dl_speed_limit_kbps: settings.dl_speed_limit_kbps ?? 0,
        ul_speed_limit_kbps: settings.ul_speed_limit_kbps ?? 0,
        speed_profile:
          settings.speed_profile === "low" || settings.speed_profile === "medium"
            ? settings.speed_profile
            : "high",
        speed_low_dl_kbps: settings.speed_low_dl_kbps ?? 256,
        speed_low_ul_kbps: settings.speed_low_ul_kbps ?? 256,
        speed_medium_dl_kbps: settings.speed_medium_dl_kbps ?? 2048,
        speed_medium_ul_kbps: settings.speed_medium_ul_kbps ?? 2048,
        speed_high_dl_kbps: settings.speed_high_dl_kbps ?? 0,
        speed_high_ul_kbps: settings.speed_high_ul_kbps ?? 0,
        close_to_tray: settings.close_to_tray ?? true,
        torznab_url: settings.torznab_url || "",
        torznab_api_key: settings.torznab_api_key || "",
        qbt_url: settings.qbt_url || "http://127.0.0.1:8080",
        qbt_username: settings.qbt_username || "",
        qbt_password: settings.qbt_password || "",
        yts_base_url: settings.yts_base_url || "https://yts.pw",
        tv_search_source: "both",
        eztv_base_url: settings.eztv_base_url || "https://eztvx.to",
        subtitle_language: settings.subtitle_language || "Arabic,English",
        auto_download_subtitles: Boolean(settings.auto_download_subtitles),
        subtitle_download_mode:
          settings.subtitle_download_mode === "fallback" ? "fallback" : "both",
        subdl_api_key: settings.subdl_api_key || "",
      });
    }
  }, [settings]);

  const currentSettingsPayload = useMemo(
    () => ({
      tmdb_api_key: tmdbKey,
      player_path: playerPath,
      auto_apply_folder_posters: autoApplyFolderPosters,
      gemini_api_key: geminiKey,
      gemini_model: "gemini-3.5-flash-lite",
      torrent_engine: torrentEngine,
      default_download_dir: defaultDownloadDir,
      dl_speed_limit_kbps: dlSpeedLimitKbps,
      ul_speed_limit_kbps: ulSpeedLimitKbps,
      speed_profile: speedProfile,
      speed_low_dl_kbps: speedLowDlKbps,
      speed_low_ul_kbps: speedLowUlKbps,
      speed_medium_dl_kbps: speedMediumDlKbps,
      speed_medium_ul_kbps: speedMediumUlKbps,
      speed_high_dl_kbps: speedHighDlKbps,
      speed_high_ul_kbps: speedHighUlKbps,
      close_to_tray: closeToTray,
      torznab_url: torznabUrl,
      torznab_api_key: torznabApiKey,
      qbt_url: qbtUrl,
      qbt_username: qbtUsername,
      qbt_password: qbtPassword,
      yts_base_url: ytsBaseUrl,
      tv_search_source: "both" as const,
      eztv_base_url: eztvBaseUrl,
      subtitle_language: subtitleLanguage,
      auto_download_subtitles: autoDownloadSubtitles,
      subtitle_download_mode: subtitleDownloadMode,
      subdl_api_key: subdlApiKey,
    }),
    [
      tmdbKey,
      playerPath,
      autoApplyFolderPosters,
      geminiKey,
      torrentEngine,
      defaultDownloadDir,
      dlSpeedLimitKbps,
      ulSpeedLimitKbps,
      speedProfile,
      speedLowDlKbps,
      speedLowUlKbps,
      speedMediumDlKbps,
      speedMediumUlKbps,
      speedHighDlKbps,
      speedHighUlKbps,
      closeToTray,
      torznabUrl,
      torznabApiKey,
      qbtUrl,
      qbtUsername,
      qbtPassword,
      ytsBaseUrl,
      eztvBaseUrl,
      subtitleLanguage,
      autoDownloadSubtitles,
      subtitleDownloadMode,
      subdlApiKey,
    ],
  );

  useEffect(() => {
    if (lastSavedJsonRef.current === null) return;
    const serialized = JSON.stringify(currentSettingsPayload);
    if (serialized === lastSavedJsonRef.current) return;

    const timer = setTimeout(async () => {
      try {
        await api.saveSettings(currentSettingsPayload);
        lastSavedJsonRef.current = serialized;
        await queryClient.invalidateQueries({ queryKey: ["settings"] });
        setMessage("Changes saved");
        setTimeout(() => {
          setMessage((prev) => (prev === "Changes saved" ? null : prev));
        }, 2000);
      } catch {
        // ignore transient save errors
      }
    }, 450);

    return () => clearTimeout(timer);
  }, [currentSettingsPayload, queryClient]);

  const movieFolders = folders.filter((f) => f.media_hint === "movie");
  const tvFolders = folders.filter((f) => f.media_hint === "tv");
  const legacyAutoFolders = folders.filter((f) => f.media_hint === "auto");

  async function handleTestQbt() {
    setQbtTesting(true);
    setQbtTestStatus(null);
    try {
      await api.saveSettings({
        tmdb_api_key: tmdbKey,
        player_path: playerPath,
        auto_apply_folder_posters: autoApplyFolderPosters,
        gemini_api_key: geminiKey,
        gemini_model: "gemini-3.5-flash-lite",
        torrent_engine: torrentEngine,
        default_download_dir: defaultDownloadDir,
        dl_speed_limit_kbps: dlSpeedLimitKbps,
        ul_speed_limit_kbps: ulSpeedLimitKbps,
        speed_profile: speedProfile,
        speed_low_dl_kbps: speedLowDlKbps,
        speed_low_ul_kbps: speedLowUlKbps,
        speed_medium_dl_kbps: speedMediumDlKbps,
        speed_medium_ul_kbps: speedMediumUlKbps,
        speed_high_dl_kbps: speedHighDlKbps,
        speed_high_ul_kbps: speedHighUlKbps,
        close_to_tray: closeToTray,
        torznab_url: torznabUrl,
        torznab_api_key: torznabApiKey,
        qbt_url: qbtUrl,
        qbt_username: qbtUsername,
        qbt_password: qbtPassword,
        yts_base_url: ytsBaseUrl,
        tv_search_source: "both",
        eztv_base_url: eztvBaseUrl,
        subtitle_language: subtitleLanguage,
        auto_download_subtitles: autoDownloadSubtitles,
        subtitle_download_mode: subtitleDownloadMode,
        subdl_api_key: subdlApiKey,
      });
      await queryClient.invalidateQueries({ queryKey: ["settings"] });
      const ver = await api.qbtTestConnection();
      setQbtTestStatus({ ok: true, text: `Connected to qBittorrent ${ver}` });
    } catch (err) {
      setQbtTestStatus({ ok: false, text: String(err) });
    } finally {
      setQbtTesting(false);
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
      title: "Select Video Player Executable",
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
    <div className="mx-auto max-w-3xl space-y-6 pb-16">
      <div>
        <h1 className="text-2xl font-medium tracking-tight">Settings & Folders</h1>
        <p className="mt-1 text-sm text-[hsl(var(--muted-foreground))]">
          Keep Movie and TV Show folders separate for accurate TMDB matching and episode grouping.
        </p>
      </div>

      {/* Movie Folders */}
      <section className="rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Film className="h-5 w-5 text-[hsl(var(--muted-foreground))]" strokeWidth={1.5} />
            <div>
              <h2 className="text-base font-medium">Movie Folders</h2>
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
                <Tooltip content="Remove folder" side="left">
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={() => handleRemoveFolder(f.id)}
                  >
                    <Trash2 className="h-4 w-4 text-red-400" />
                  </Button>
                </Tooltip>
              </div>
            ))
          )}
        </div>
      </section>

      {/* TV Show Folders */}
      <section className="rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Tv className="h-5 w-5 text-[hsl(var(--muted-foreground))]" strokeWidth={1.5} />
            <div>
              <h2 className="text-base font-medium">TV Show Folders</h2>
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
                <Tooltip content="Remove folder" side="left">
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={() => handleRemoveFolder(f.id)}
                  >
                    <Trash2 className="h-4 w-4 text-red-400" />
                  </Button>
                </Tooltip>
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
                <Tooltip content="Remove folder" side="left">
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={() => handleRemoveFolder(f.id)}
                  >
                    <Trash2 className="h-4 w-4 text-red-400" />
                  </Button>
                </Tooltip>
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
          <Tooltip content="Re-parse and match only items missing TMDB data" side="top">
            <Button
              variant="secondary"
              onClick={handleRematch}
              disabled={scanning || folders.length === 0}
            >
              <RefreshCw className="h-4 w-4" />
              Re-match Unmatched Only
            </Button>
          </Tooltip>
          <Tooltip content="Clear indexed items without scanning" side="top">
            <Button
              variant="outline"
              onClick={handleResetOnly}
              disabled={scanning}
            >
              <Trash2 className="h-4 w-4 text-red-400" />
              Reset Library
            </Button>
          </Tooltip>
          <Tooltip content="Clear indexed items and re-scan from scratch" side="top">
            <Button
              variant="outline"
              onClick={handleResetAndRescan}
              disabled={scanning || folders.length === 0}
            >
              <RotateCcw className="h-4 w-4" />
              Reset & Re-scan All
            </Button>
          </Tooltip>
        </div>

        {scanResult && (
          <span className="text-xs text-emerald-400">
            Found {scanResult.files_found} files • {scanResult.new_files} new •{" "}
            {scanResult.tmdb_matched} matched on TMDB
          </span>
        )}
      </div>

      {/* Library & Playback */}
      <div className="space-y-6">
        <div className="rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-6 space-y-6">
          <div className="space-y-1">
            <h2 className="text-base font-medium">Library &amp; Playback</h2>
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              TMDB metadata matching, folder icons, and default video player.
            </p>
          </div>
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-sm font-medium">
              <KeyRound className="h-4 w-4 text-[hsl(var(--muted-foreground))]" strokeWidth={1.5} />
              TMDB API Key (v3 auth)
            </label>
            <button
              type="button"
              onClick={() => openUrl("https://www.themoviedb.org/settings/api")}
              className="inline-flex items-center gap-1 text-xs font-medium text-[hsl(var(--primary))] hover:underline cursor-pointer"
            >
              Get a free TMDB API key
              <ExternalLink className="h-3 w-3" />
            </button>
          </div>
          <Input
            type="password"
            value={tmdbKey}
            onChange={(e) => setTmdbKey(e.target.value)}
            placeholder="Paste your TMDB API key..."
          />
          <p className="text-xs text-[hsl(var(--muted-foreground))]">
            Used to fetch posters, backdrops, directors, cast, genres, and release years. Sign in to themoviedb.org, open Settings → API, and copy your API Key (v3 auth).
          </p>
        </div>

        <div className="space-y-2">
          <label className="flex items-center gap-2 text-sm font-medium">
            <PlaySquare className="h-4 w-4 text-[hsl(var(--muted-foreground))]" strokeWidth={1.5} />
            Video Player
          </label>
          {detectedPlayers.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              <Button
                type="button"
                size="sm"
                variant={playerPath === "" ? "default" : "outline"}
                onClick={() => setPlayerPath("")}
              >
                System Default
              </Button>
              {detectedPlayers.map((p) => (
                <Button
                  key={p.path}
                  type="button"
                  size="sm"
                  variant={playerPath === p.path ? "default" : "outline"}
                  onClick={() => setPlayerPath(p.path)}
                >
                  {p.name}
                </Button>
              ))}
            </div>
          )}
          <div className="flex gap-2">
            <Input
              value={playerPath}
              onChange={(e) => setPlayerPath(e.target.value)}
              placeholder="Leave empty for Windows default player, or browse for an .exe..."
            />
            <Button type="button" variant="outline" onClick={handlePickPlayer}>
              Browse...
            </Button>
          </div>
          <p className="text-xs text-[hsl(var(--muted-foreground))]">
            Leave empty to open videos with your system default player, or pick an installed player above.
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

        {/* Subtitles (SubDL) */}
        <div className="rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-6 space-y-4">
          <div className="space-y-1">
            <h2 className="flex items-center gap-2 text-base font-medium">
              <Subtitles className="h-4 w-4 shrink-0 text-[hsl(var(--muted-foreground))]" strokeWidth={1.5} />
              Subtitles (SubDL)
            </h2>
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              Set your Primary and Secondary subtitle languages. Streams automatically load Primary first (falling back to Secondary).
            </p>
          </div>

          {(() => {
            const parts = subtitleLanguage
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean);
            const primaryLang = parts[0] || "Arabic";
            const secondaryLang = parts[1] || "";
            const langChoices = [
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
            ];
            const updateLangs = (nextPrimary: string, nextSecondary: string) => {
              const list = [nextPrimary];
              if (nextSecondary && nextSecondary !== nextPrimary) {
                list.push(nextSecondary);
              }
              setSubtitleLanguage(list.join(","));
            };
            return (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="space-y-1">
                  <label className="block text-xs font-medium">Primary Language</label>
                  <Select
                    size="sm"
                    value={primaryLang}
                    onChange={(e) => updateLangs(e.target.value, secondaryLang)}
                    className="w-full"
                  >
                    {langChoices.map((lang) => (
                      <option key={lang} value={lang}>
                        {lang}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="space-y-1">
                  <label className="block text-xs font-medium">Secondary Language</label>
                  <Select
                    size="sm"
                    value={secondaryLang}
                    onChange={(e) => updateLangs(primaryLang, e.target.value)}
                    className="w-full"
                  >
                    <option value="">None</option>
                    {langChoices
                      .filter((l) => l !== primaryLang)
                      .map((lang) => (
                        <option key={lang} value={lang}>
                          {lang}
                        </option>
                      ))}
                  </Select>
                </div>
                <div className="space-y-1">
                  <label className="block text-xs font-medium">Auto-Download Mode</label>
                  <Select
                    size="sm"
                    value={subtitleDownloadMode}
                    onChange={(e) =>
                      setSubtitleDownloadMode(e.target.value as "both" | "fallback")
                    }
                    className="w-full"
                  >
                    <option value="both">Download Both Languages</option>
                    <option value="fallback">Primary, Fallback to Secondary</option>
                  </Select>
                </div>
              </div>
            );
          })()}

          <div className="space-y-1">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium">SubDL API Key</span>
              <button
                type="button"
                onClick={() => openUrl("https://subdl.com/panel/api")}
                className="inline-flex items-center gap-1 text-[11px] text-[hsl(var(--primary))] hover:underline cursor-pointer"
              >
                Get free key <ExternalLink className="h-3 w-3" />
              </button>
            </div>
            <Input
              type="password"
              value={subdlApiKey}
              onChange={(e) => setSubdlApiKey(e.target.value)}
              placeholder="Paste your SubDL API key..."
            />
          </div>

          <div
            role="switch"
            aria-checked={autoDownloadSubtitles}
            tabIndex={0}
            onClick={() => setAutoDownloadSubtitles((v) => !v)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                setAutoDownloadSubtitles((v) => !v);
              }
            }}
            className="flex items-center justify-between gap-4 border-t border-[hsl(var(--border))] pt-3 cursor-pointer"
          >
            <div className="space-y-0.5">
              <div className="text-xs font-medium">
                Auto-download subtitles on download, stream, or open
              </div>
              <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                Automatically fetch matching subtitles in your Primary/Secondary languages when starting a download, streaming, or opening a library movie without subtitles.
              </p>
            </div>
            <span
              className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                autoDownloadSubtitles ? "bg-[hsl(var(--primary))]" : "bg-zinc-700"
              }`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                  autoDownloadSubtitles ? "translate-x-4" : "translate-x-0.5"
                }`}
              />
            </span>
          </div>
        </div>

        {/* AI Companion */}
        <div className="rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-6 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <h2 className="flex items-center gap-2 text-base font-medium">
                <MessageSquare className="h-4 w-4 shrink-0 text-[hsl(var(--muted-foreground))]" strokeWidth={1.5} />
                AI Companion
              </h2>
              <p className="text-xs text-[hsl(var(--muted-foreground))]">
                Optional Gemini API key for mood-based recommendations from your library.
              </p>
            </div>
            <button
              type="button"
              onClick={() => openUrl("https://aistudio.google.com/apikey")}
              className="inline-flex items-center gap-1 text-xs font-medium text-[hsl(var(--primary))] hover:underline cursor-pointer"
            >
              Get a free Gemini API key
              <ExternalLink className="h-3 w-3" />
            </button>
          </div>
          <div className="space-y-2">
            <label className="block text-xs font-medium text-[hsl(var(--muted-foreground))]">
              Gemini API Key
            </label>
            <Input
              type="password"
              value={geminiKey}
              onChange={(e) => setGeminiKey(e.target.value)}
              placeholder="Paste your Gemini API key..."
            />
          </div>
        </div>

        {/* Downloads & Torrents (Built-in + optional qBittorrent + YTS) */}
        <div
          id="settings-qbt"
          className="rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-6 space-y-6"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <h2 className="flex items-center gap-2 text-base font-medium">
                <Download className="h-4 w-4 shrink-0 text-[hsl(var(--muted-foreground))]" strokeWidth={1.5} />
                Downloads &amp; Torrents
              </h2>
              <p className="text-xs text-[hsl(var(--muted-foreground))]">
                Use Watchflow&apos;s built-in torrent engine or connect an external qBittorrent WebUI.
              </p>
            </div>
            {torrentEngine === "qbittorrent" && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={qbtTesting}
                onClick={handleTestQbt}
              >
                {qbtTesting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                Test Connection
              </Button>
            )}
          </div>

          <div className="space-y-4">
            <div className="space-y-2">
              <label className="block text-xs font-medium text-[hsl(var(--muted-foreground))]">
                Torrent Engine
              </label>
              <div className="inline-flex rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-1">
                <button
                  type="button"
                  onClick={() => setTorrentEngine("builtin")}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                    torrentEngine === "builtin"
                      ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))]"
                      : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                  }`}
                >
                  Built-in (Recommended)
                </button>
                <button
                  type="button"
                  onClick={() => setTorrentEngine("qbittorrent")}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                    torrentEngine === "qbittorrent"
                      ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))]"
                      : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                  }`}
                >
                  qBittorrent (External)
                </button>
              </div>
            </div>

            {torrentEngine === "builtin" ? (
              <div className="space-y-3">
                <div className="space-y-2">
                  <label className="block text-xs font-medium text-[hsl(var(--muted-foreground))]">
                    Default Download Folder (Games, Programs &amp; Other)
                  </label>
                  <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                    Movies and TV Shows automatically default to your watched Library folders above.
                  </p>
                  <div className="flex gap-2">
                    <Input
                      value={defaultDownloadDir}
                      onChange={(e) => setDefaultDownloadDir(e.target.value)}
                      placeholder="Default: Downloads\Watchflow"
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={async () => {
                        const selected = await openDialog({
                          directory: true,
                          multiple: false,
                        });
                        if (typeof selected === "string" && selected.trim()) {
                          setDefaultDownloadDir(selected);
                        }
                      }}
                    >
                      Browse
                    </Button>
                  </div>
                </div>
                <div className="space-y-3 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/50 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-xs font-medium text-[hsl(var(--foreground))]">
                        Traffic Limits
                      </div>
                      <div className="text-[11px] text-[hsl(var(--muted-foreground))]">
                        Switch between Low, Medium, and High anytime from the Downloads toolbar.
                      </div>
                    </div>
                    <div className="inline-flex h-7 items-center rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-0.5">
                      {(["low", "medium", "high"] as const).map((p) => (
                        <button
                          key={p}
                          type="button"
                          onClick={() => setSpeedProfile(p)}
                          className={`rounded-md px-2.5 py-0.5 text-[11px] font-medium capitalize transition-colors cursor-pointer ${
                            speedProfile === p
                              ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))]"
                              : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                          }`}
                        >
                          {p}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-[120px_1fr_1fr_1fr] items-center gap-2 text-xs">
                    <div />
                    <div className="text-[11px] font-medium text-[hsl(var(--muted-foreground))]">Low</div>
                    <div className="text-[11px] font-medium text-[hsl(var(--muted-foreground))]">Medium</div>
                    <div className="text-[11px] font-medium text-[hsl(var(--muted-foreground))]">High</div>

                    <div className="text-[11px] text-[hsl(var(--muted-foreground))]">Download speed</div>
                    <SpeedLimitSelect value={speedLowDlKbps} onChange={setSpeedLowDlKbps} />
                    <SpeedLimitSelect value={speedMediumDlKbps} onChange={setSpeedMediumDlKbps} />
                    <Select size="sm" value="0" disabled>
                      <option value="0">Unlimited</option>
                    </Select>

                    <div className="text-[11px] text-[hsl(var(--muted-foreground))]">Upload speed</div>
                    <SpeedLimitSelect value={speedLowUlKbps} onChange={setSpeedLowUlKbps} />
                    <SpeedLimitSelect value={speedMediumUlKbps} onChange={setSpeedMediumUlKbps} />
                    <Select size="sm" value="0" disabled>
                      <option value="0">Unlimited</option>
                    </Select>
                  </div>
                </div>
                <div
                  role="switch"
                  aria-checked={closeToTray}
                  tabIndex={0}
                  onClick={() => setCloseToTray((v) => !v)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setCloseToTray((v) => !v);
                    }
                  }}
                  className="flex items-center justify-between gap-4 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/50 px-3.5 py-2.5 cursor-pointer select-none"
                >
                  <div>
                    <div className="text-xs font-medium text-[hsl(var(--foreground))]">
                      Keep downloading in system tray when closing window
                    </div>
                    <div className="text-[11px] text-[hsl(var(--muted-foreground))]">
                      Clicking X hides Watchflow to the tray so active downloads continue. Use Quit in the tray menu to exit.
                    </div>
                  </div>
                  <span
                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                      closeToTray ? "bg-[hsl(var(--primary))]" : "bg-zinc-700"
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                        closeToTray ? "translate-x-4" : "translate-x-0.5"
                      }`}
                    />
                  </span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/50 px-3.5 py-2.5">
                  <p className="text-xs text-[hsl(var(--muted-foreground))]">
                    Handle <code className="text-[hsl(var(--foreground))]">.torrent</code> files and{" "}
                    <code className="text-[hsl(var(--foreground))]">magnet:</code> links from your browser.
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      void api.openDefaultAppsSettings();
                    }}
                  >
                    Windows Default Apps
                  </Button>
                </div>
                <div className="space-y-2 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/50 px-3.5 py-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs text-[hsl(var(--muted-foreground))]">
                      Move existing torrents from qBittorrent into the built-in engine (pauses them in qBittorrent, keeps files in place).
                    </p>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={migratingQbt}
                      onClick={async () => {
                        setMigratingQbt(true);
                        setMigrationStatus(null);
                        try {
                          const res = await api.qbtImportToBuiltin();
                          await queryClient.invalidateQueries({ queryKey: ["qbt-torrents"] });
                          const details: string[] = [];
                          if (res.skipped_qb_ext.length > 0) {
                            details.push(
                              `Skipped ${res.skipped_qb_ext.length} incomplete (.!qB): ${res.skipped_qb_ext.join(", ")}`,
                            );
                          }
                          if (res.failed.length > 0) {
                            details.push(`Failed ${res.failed.length}: ${res.failed.join(" | ")}`);
                          }
                          setMigrationStatus({
                            ok: res.failed.length === 0,
                            text:
                              res.total_found === 0
                                ? "No torrents found in qBittorrent."
                                : `Imported ${res.imported} of ${res.total_found} torrent${res.total_found === 1 ? "" : "s"}${res.paused_in_qbt > 0 ? ` (${res.paused_in_qbt} paused in qBittorrent)` : ""}.`,
                            details,
                          });
                        } catch (err) {
                          setMigrationStatus({
                            ok: false,
                            text: `Import failed: ${String(err)}`,
                          });
                        } finally {
                          setMigratingQbt(false);
                        }
                      }}
                    >
                      {migratingQbt ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                      Import from qBittorrent
                    </Button>
                  </div>
                  {migrationStatus && (
                    <div className="space-y-1">
                      <p
                        className={`text-xs ${migrationStatus.ok ? "text-emerald-400" : "text-red-400"}`}
                      >
                        {migrationStatus.text}
                      </p>
                      {migrationStatus.details?.map((line, i) => (
                        <p key={i} className="text-[11px] text-[hsl(var(--muted-foreground))]">
                          {line}
                        </p>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <>
                <div className="space-y-2">
                  <label className="block text-xs font-medium text-[hsl(var(--muted-foreground))]">
                    qBittorrent WebUI URL
                  </label>
                  <Input
                    value={qbtUrl}
                    onChange={(e) => setQbtUrl(e.target.value)}
                    placeholder="http://127.0.0.1:8080"
                  />
                </div>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="space-y-2">
                    <label className="block text-xs font-medium text-[hsl(var(--muted-foreground))]">
                      WebUI Username (optional)
                    </label>
                    <Input
                      value={qbtUsername}
                      onChange={(e) => setQbtUsername(e.target.value)}
                      placeholder="admin"
                    />
                  </div>
                  <div className="space-y-2">
                    <label className="block text-xs font-medium text-[hsl(var(--muted-foreground))]">
                      WebUI Password (optional)
                    </label>
                    <Input
                      type="password"
                      value={qbtPassword}
                      onChange={(e) => setQbtPassword(e.target.value)}
                      placeholder="Leave empty if localhost bypass is enabled"
                    />
                  </div>
                </div>
                {qbtTestStatus && (
                  <p className={`text-xs ${qbtTestStatus.ok ? "text-emerald-400" : "text-red-400"}`}>
                    {qbtTestStatus.text}
                  </p>
                )}
              </>
            )}
          </div>

          <div id="settings-yts" className="grid grid-cols-1 gap-4 border-t border-[hsl(var(--border))] pt-5 sm:grid-cols-2">
            <div className="space-y-2">
              <label className="flex items-center gap-2 text-xs font-medium text-[hsl(var(--muted-foreground))]">
                <Globe className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
                YTS Mirror URL (Movies)
              </label>
              <Input
                value={ytsBaseUrl}
                onChange={(e) => setYtsBaseUrl(e.target.value)}
                placeholder="https://yts.pw"
              />
            </div>
            <div className="space-y-2">
              <label className="flex items-center gap-2 text-xs font-medium text-[hsl(var(--muted-foreground))]">
                <Globe className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
                EZTV Mirror URL (TV Shows)
              </label>
              <Input
                value={eztvBaseUrl}
                onChange={(e) => setEztvBaseUrl(e.target.value)}
                placeholder="https://eztvx.to"
              />
            </div>
          </div>

          <div className="space-y-3 border-t border-[hsl(var(--border))] pt-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold text-[hsl(var(--foreground))]">
                  Torznab Indexer (Optional — Prowlarr / Jackett)
                </h3>
                <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                  Search additional movie &amp; TV indexers without needing qBittorrent plugins.
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={torznabTesting || !torznabUrl.trim()}
                onClick={async () => {
                  setTorznabTesting(true);
                  setTorznabTestStatus(null);
                  try {
                    await api.saveSettings(currentSettingsPayload);
                    const msg = await api.testTorznabConnection();
                    setTorznabTestStatus({ ok: true, text: msg });
                  } catch (err) {
                    setTorznabTestStatus({ ok: false, text: String(err) });
                  } finally {
                    setTorznabTesting(false);
                  }
                }}
              >
                {torznabTesting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                Test Torznab
              </Button>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-[hsl(var(--muted-foreground))]">
                  Torznab Endpoint URL
                </label>
                <Input
                  value={torznabUrl}
                  onChange={(e) => setTorznabUrl(e.target.value)}
                  placeholder="http://127.0.0.1:9696/1/api"
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-[hsl(var(--muted-foreground))]">
                  Torznab API Key
                </label>
                <Input
                  type="password"
                  value={torznabApiKey}
                  onChange={(e) => setTorznabApiKey(e.target.value)}
                  placeholder="Indexer API key"
                />
              </div>
            </div>
            {torznabTestStatus && (
              <p className={`text-xs ${torznabTestStatus.ok ? "text-emerald-400" : "text-red-400"}`}>
                {torznabTestStatus.text}
              </p>
            )}
          </div>
        </div>

      </div>

      {/* App Updates */}
      <div className="rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-6 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">Updates</h2>
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              Current version: <span className="font-mono text-[hsl(var(--foreground))]">v{appVersion}</span>
            </p>
          </div>

          <div className="flex items-center gap-2">
            {availableUpdate ? (
              <Button
                type="button"
                disabled={installingUpdate}
                onClick={async () => {
                  setInstallingUpdate(true);
                  setUpdateStatus("Downloading & installing update...");
                  try {
                    await availableUpdate.downloadAndInstall();
                    await relaunch();
                  } catch (err) {
                    setUpdateStatus(`Update failed: ${String(err)}`);
                    setInstallingUpdate(false);
                  }
                }}
              >
                {installingUpdate ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Download className="h-4 w-4" />
                )}
                {installingUpdate
                  ? "Installing..."
                  : `Install v${availableUpdate.version}`}
              </Button>
            ) : (
              <Button
                type="button"
                variant="outline"
                disabled={checkingUpdate}
                onClick={async () => {
                  setCheckingUpdate(true);
                  setUpdateStatus(null);
                  try {
                    const upd = await check();
                    if (upd) {
                      setAvailableUpdate(upd);
                      setUpdateStatus(`Update v${upd.version} is available.`);
                    } else {
                      setUpdateStatus("You are on the latest version.");
                    }
                  } catch (err) {
                    setUpdateStatus(`Could not check for updates: ${String(err)}`);
                  } finally {
                    setCheckingUpdate(false);
                  }
                }}
              >
                {checkingUpdate ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <RefreshCw className="h-4 w-4" />
                )}
                {checkingUpdate ? "Checking..." : "Check for Updates"}
              </Button>
            )}
          </div>
        </div>
        {updateStatus && (
          <p className="text-xs text-[hsl(var(--muted-foreground))]">
            {updateStatus}
          </p>
        )}
      </div>

      {/* Support & Donations */}
      <div className="rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-6 space-y-4">
        <div>
          <h3 className="text-base font-medium">Support &amp; Donations</h3>
          <p className="text-xs text-[hsl(var(--muted-foreground))]">
            Questions, bug reports, suggestions, or want to support Watchflow?
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[hsl(var(--border))] pt-4">
          <div className="space-y-0.5">
            <div className="text-xs font-medium">Support &amp; Feedback Email</div>
            <div className="font-mono text-xs text-[hsl(var(--muted-foreground))]">
              ramizmortada@gmail.com
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText("ramizmortada@gmail.com");
                  setCopiedEmail(true);
                  setTimeout(() => setCopiedEmail(false), 2000);
                } catch {
                  // ignore clipboard errors
                }
              }}
            >
              {copiedEmail ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  Copy Email
                </>
              )}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() =>
                openUrl("mailto:ramizmortada@gmail.com?subject=Watchflow%20Support")
              }
            >
              <Mail className="h-3.5 w-3.5" />
              Email
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[hsl(var(--border))] pt-4">
          <div className="space-y-0.5">
            <div className="text-xs font-medium">Support the Project</div>
            <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
              If you enjoy using Watchflow, you can help support ongoing development.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => openUrl("https://paypal.me/RMortada")}
          >
            <Heart className="h-3.5 w-3.5 text-rose-400" />
            Donate via PayPal
            <ExternalLink className="h-3 w-3 opacity-70" />
          </Button>
        </div>
      </div>

      {/* Footer Credit */}
      <div className="pt-2 text-center text-xs text-[hsl(var(--muted-foreground))]">
        Made by{" "}
        <button
          type="button"
          onClick={() => openUrl("https://ramizdesign.com")}
          className="inline-flex items-center gap-1 font-medium text-[hsl(var(--foreground))] hover:text-[hsl(var(--primary))] hover:underline cursor-pointer"
        >
          Ramiz
          <ExternalLink className="h-3 w-3 opacity-70" />
        </button>
      </div>
      <Toast message={message} />
    </div>
  );
}
