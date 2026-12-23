import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getVersion } from "@tauri-apps/api/app";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import {
  Bug,
  Check,
  Copy,
  Download,
  ExternalLink,
  Film,
  FolderPlus,
  Globe,
  Heart,
  Keyboard,
  KeyRound,
  Loader2,
  Mail,
  MessageSquare,
  Pencil,
  PlaySquare,
  RefreshCw,
  RotateCcw,
  Subtitles,
  Trash2,
  Tv,
  Upload,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Toast } from "@/components/ui/toast";
import { Tooltip } from "@/components/ui/tooltip";
import { SettingsDataTab } from "@/components/SettingsDataTab";
import { DeleteConfirmDialog } from "@/components/DeleteConfirmDialog";
import { SubtitleStyleControls } from "@/components/SubtitleStyleControls";
import { PlayerShortcutsSettings } from "@/components/PlayerShortcutsSettings";
import { PlayerMouseSettings } from "@/components/PlayerMouseSettings";
import { resolveMouseKeymap } from "@/lib/player/mouse";
import {
  SUBTITLE_STYLE_DEFAULTS,
  type SubtitleStyle,
} from "@/lib/subtitles/style";
import type { ProfileInfo, ScanResult } from "@/types";

interface SettingsViewProps {
  scanTarget: "movie" | "tv" | "all" | null;
  onStartScan: (mediaType?: "movie" | "tv") => Promise<ScanResult | null>;
  onRematchUnmatched: () => Promise<ScanResult | null>;
  focusSection?: "torrents" | "yts" | "controls" | null;
  onFocusedSection?: () => void;
  onProfileChanged?: (action: () => Promise<unknown>) => Promise<void>;
  onOpenAddProfile?: () => void;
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
  onProfileChanged,
  onOpenAddProfile,
}: SettingsViewProps) {
  const scanning = scanTarget !== null;
  const queryClient = useQueryClient();

  const { data: settings } = useQuery({
    queryKey: ["settings"],
    queryFn: api.getSettings,
  });

  // The built-in player also saves settings (subtitle style) from its own
  // window. Refresh this page when that happens so the controls show the
  // latest values and a later edit here cannot write an older style back.
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    listen("settings-changed", () => {
      if (!disposed) void queryClient.invalidateQueries({ queryKey: ["settings"] });
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [queryClient]);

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
  const [useCustomTmdbKey, setUseCustomTmdbKey] = useState(false);
  const [playerPath, setPlayerPath] = useState("");
  const [playerMode, setPlayerMode] = useState<"builtin" | "external">("external");
  const [autoApplyFolderPosters, setAutoApplyFolderPosters] = useState(false);
  const [geminiKey, setGeminiKey] = useState("");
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
  const [stremioAddons, setStremioAddons] = useState<import("../types").StremioAddonConfig[]>([]);
  const [newStremioUrl, setNewStremioUrl] = useState("");
  const [stremioAdding, setStremioAdding] = useState(false);
  const [stremioStatus, setStremioStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [ytsBaseUrl, setYtsBaseUrl] = useState("https://yts.pw");
  const [eztvBaseUrl, setEztvBaseUrl] = useState("https://eztvx.to");
  const [akwamBaseUrl, setAkwamBaseUrl] = useState("https://akwam.ss");
  const [subtitleLanguage, setSubtitleLanguage] = useState("Arabic,English");
  const [autoDownloadSubtitles, setAutoDownloadSubtitles] = useState(false);
  const [subtitleDownloadMode, setSubtitleDownloadMode] = useState<"both" | "fallback">("both");
  const [subdlApiKey, setSubdlApiKey] = useState("");
  // Subtitle style (C5) — global, applied live to the built-in player.
  const [subtitleStyle, setSubtitleStyle] = useState<SubtitleStyle>(SUBTITLE_STYLE_DEFAULTS);
  const [notificationQuality, setNotificationQuality] = useState<
    "any" | "720p+" | "1080p+" | "1080p" | "2160p" | "720p"
  >("any");
  const [showMoodFilter, setShowMoodFilter] = useState(false);
  const [autoNotifyUpNext, setAutoNotifyUpNext] = useState(false);
  const [activeSection, setActiveSection] = useState<string>("settings-folders");
  const [scanResult, setScanResult] = useState<ScanResult | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const lastSavedJsonRef = useRef<string | null>(null);
  const lastNotificationQualityRef = useRef<string | null>(null);
  // Built-in player keyboard shortcut overrides (D1/D2): action id → binding.
  // Edited by the remap card below, saved with the rest of Settings.
  const [playerShortcuts, setPlayerShortcuts] = useState<Record<string, string>>({});
  const [playerMouseButtons, setPlayerMouseButtons] = useState<Record<string, string>>(() => ({
    ...resolveMouseKeymap(),
  }));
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
    const id =
      focusSection === "torrents"
        ? "settings-torrents"
        : focusSection === "yts"
          ? "settings-yts"
          : "settings-controls";
    setActiveSection(id);
    requestAnimationFrame(() => {
      document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
      onFocusedSection?.();
    });
  }, [focusSection, onFocusedSection]);

  useEffect(() => {
    if (settings) {
      setTmdbKey(settings.tmdb_api_key);
      setUseCustomTmdbKey(Boolean(settings.use_custom_tmdb_key));
      setPlayerPath(settings.player_path);
      setPlayerMode(settings.player_mode === "builtin" ? "builtin" : "external");
      setAutoApplyFolderPosters(settings.auto_apply_folder_posters);
      setGeminiKey(settings.gemini_api_key);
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
      setStremioAddons(settings.stremio_addons || []);
      setPlayerShortcuts(settings.player_shortcuts ?? {});
      setPlayerMouseButtons({ ...resolveMouseKeymap(settings.player_mouse_buttons) });
      setYtsBaseUrl(settings.yts_base_url || "https://yts.pw");
      setEztvBaseUrl(settings.eztv_base_url || "https://eztvx.to");
      setAkwamBaseUrl(settings.akwam_base_url || "https://akwam.ss");
      setSubtitleLanguage(settings.subtitle_language || "Arabic,English");
      setAutoDownloadSubtitles(Boolean(settings.auto_download_subtitles));
      setSubtitleDownloadMode(settings.subtitle_download_mode === "fallback" ? "fallback" : "both");
      setSubdlApiKey(settings.subdl_api_key || "");
      const nextStyle: SubtitleStyle = {
        font: (settings.subtitle_font ?? "").trim(),
        fontSize: Math.round(Math.max(12, Math.min(120, settings.subtitle_font_size ?? 38))),
        color: (settings.subtitle_color || "#ffffff").toLowerCase(),
        outlineSize: Math.max(0, Math.min(12, settings.subtitle_outline_size ?? 1.65)),
        outlineColor: (settings.subtitle_outline_color || "#000000").toLowerCase(),
        backgroundColor: (settings.subtitle_background_color || "#000000").toLowerCase(),
        backgroundOpacity: Math.round(
          Math.max(0, Math.min(100, settings.subtitle_background_opacity ?? 69)),
        ),
        position: Math.round(Math.max(0, Math.min(100, settings.subtitle_position ?? 100))),
        bold: Boolean(settings.subtitle_bold),
        italic: Boolean(settings.subtitle_italic),
        assOverride:
          settings.subtitle_ass_override === "no" ||
          settings.subtitle_ass_override === "scale" ||
          settings.subtitle_ass_override === "strip"
            ? settings.subtitle_ass_override
            : "force",
      };
      setSubtitleStyle(nextStyle);
      const nq =
        settings.notification_quality === "720p+" ||
        settings.notification_quality === "1080p+" ||
        settings.notification_quality === "1080p" ||
        settings.notification_quality === "2160p" ||
        settings.notification_quality === "720p"
          ? settings.notification_quality
          : "any";
      setNotificationQuality(nq);
      setShowMoodFilter(Boolean(settings.show_mood_filter));
      setAutoNotifyUpNext(Boolean(settings.auto_notify_up_next));
      lastNotificationQualityRef.current = nq;
      lastSavedJsonRef.current = JSON.stringify({
        tmdb_api_key: settings.tmdb_api_key,
        use_custom_tmdb_key: Boolean(settings.use_custom_tmdb_key),
        player_path: settings.player_path,
        player_mode: settings.player_mode === "builtin" ? "builtin" : "external",
        auto_apply_folder_posters: settings.auto_apply_folder_posters,
        gemini_api_key: settings.gemini_api_key,
        gemini_model: "gemini-3.5-flash-lite",
        torrent_engine: "builtin",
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
        qbt_url: "",
        qbt_username: "",
        qbt_password: "",
        yts_base_url: settings.yts_base_url || "https://yts.pw",
        tv_search_source: "both",
        eztv_base_url: settings.eztv_base_url || "https://eztvx.to",
        akwam_base_url: settings.akwam_base_url || "https://akwam.ss",
        subtitle_language: settings.subtitle_language || "Arabic,English",
        auto_download_subtitles: Boolean(settings.auto_download_subtitles),
        subtitle_download_mode:
          settings.subtitle_download_mode === "fallback" ? "fallback" : "both",
        subtitle_font: nextStyle.font,
        subtitle_font_size: nextStyle.fontSize,
        subtitle_color: nextStyle.color,
        subtitle_outline_size: nextStyle.outlineSize,
        subtitle_outline_color: nextStyle.outlineColor,
        subtitle_background_color: nextStyle.backgroundColor,
        subtitle_background_opacity: nextStyle.backgroundOpacity,
        subtitle_position: nextStyle.position,
        subtitle_bold: nextStyle.bold,
        subtitle_italic: nextStyle.italic,
        subtitle_ass_override: nextStyle.assOverride,
        subdl_api_key: settings.subdl_api_key || "",
        notification_quality: nq,
        show_mood_filter: Boolean(settings.show_mood_filter),
        auto_notify_up_next: Boolean(settings.auto_notify_up_next),
        stremio_addons: settings.stremio_addons || [],
        player_shortcuts: settings.player_shortcuts ?? {},
        player_mouse_buttons: resolveMouseKeymap(settings.player_mouse_buttons),
      });
    }
  }, [settings]);

  const currentSettingsPayload = useMemo(
    () => ({
      tmdb_api_key: tmdbKey,
      use_custom_tmdb_key: useCustomTmdbKey,
      player_path: playerPath,
      player_mode: playerMode,
      auto_apply_folder_posters: autoApplyFolderPosters,
      gemini_api_key: geminiKey,
      gemini_model: "gemini-3.5-flash-lite",
      torrent_engine: "builtin" as const,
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
      qbt_url: "",
      qbt_username: "",
      qbt_password: "",
      yts_base_url: ytsBaseUrl,
      tv_search_source: "both" as const,
      eztv_base_url: eztvBaseUrl,
      akwam_base_url: akwamBaseUrl,
      subtitle_language: subtitleLanguage,
      auto_download_subtitles: autoDownloadSubtitles,
      subtitle_download_mode: subtitleDownloadMode,
      subtitle_font: subtitleStyle.font,
      subtitle_font_size: subtitleStyle.fontSize,
      subtitle_color: subtitleStyle.color,
      subtitle_outline_size: subtitleStyle.outlineSize,
      subtitle_outline_color: subtitleStyle.outlineColor,
      subtitle_background_color: subtitleStyle.backgroundColor,
      subtitle_background_opacity: subtitleStyle.backgroundOpacity,
      subtitle_position: subtitleStyle.position,
      subtitle_bold: subtitleStyle.bold,
      subtitle_italic: subtitleStyle.italic,
      subtitle_ass_override: subtitleStyle.assOverride,
      subdl_api_key: subdlApiKey,
      notification_quality: notificationQuality,
      show_mood_filter: showMoodFilter,
      auto_notify_up_next: autoNotifyUpNext,
      stremio_addons: stremioAddons,
      player_shortcuts: playerShortcuts,
      player_mouse_buttons: playerMouseButtons,
    }),
    [
      tmdbKey,
      useCustomTmdbKey,
      playerPath,
      playerMode,
      autoApplyFolderPosters,
      geminiKey,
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
      ytsBaseUrl,
      eztvBaseUrl,
      akwamBaseUrl,
      subtitleLanguage,
      autoDownloadSubtitles,
      subtitleDownloadMode,
      subtitleStyle,
      subdlApiKey,
      notificationQuality,
      showMoodFilter,
      autoNotifyUpNext,
      stremioAddons,
      playerShortcuts,
      playerMouseButtons,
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
        await queryClient.invalidateQueries({ queryKey: ["torrent-search-detail"] });
        await queryClient.invalidateQueries({ queryKey: ["torrent-search-episode"] });
        if (
          lastNotificationQualityRef.current !== null &&
          lastNotificationQualityRef.current !== currentSettingsPayload.notification_quality
        ) {
          lastNotificationQualityRef.current = currentSettingsPayload.notification_quality;
          const updated = await api.refreshWishlistAvailability(true);
          queryClient.setQueryData(["want-to-download"], updated);
        } else {
          lastNotificationQualityRef.current = currentSettingsPayload.notification_quality;
        }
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
      setPlayerMode("external");
    }
  }

  const [deleteProfileTarget, setDeleteProfileTarget] = useState<ProfileInfo | null>(null);
  const [deletingProfile, setDeletingProfile] = useState(false);
  const [renamingProfileId, setRenamingProfileId] = useState<string | null>(null);
  const [renameProfileValue, setRenameProfileValue] = useState("");
  const [renamingProfileBusy, setRenamingProfileBusy] = useState(false);

  async function handleRenameProfile(id: string) {
    const trimmed = renameProfileValue.trim();
    if (!trimmed || renamingProfileBusy) return;
    setRenamingProfileBusy(true);
    try {
      await api.renameProfile(id, trimmed);
      await queryClient.invalidateQueries({ queryKey: ["profiles"] });
      setRenamingProfileId(null);
      setRenameProfileValue("");
    } catch (err) {
      setMessage(String(err));
    } finally {
      setRenamingProfileBusy(false);
    }
  }
  const [deleteFolderTarget, setDeleteFolderTarget] = useState<{ id: number; path: string } | null>(null);
  const [deletingFolder, setDeletingFolder] = useState(false);

  const { data: profilesManifest } = useQuery({
    queryKey: ["profiles"],
    queryFn: api.listProfiles,
    staleTime: 60_000,
  });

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

  const showDebuggingSettings = import.meta.env.DEV;

  const settingsNavItems = [
    { id: "settings-profiles", label: "Profiles", icon: Users },
    { id: "settings-folders", label: "Folders & Scan", icon: FolderPlus },
    { id: "settings-playback", label: "Library & Playback", icon: PlaySquare },
    { id: "settings-subtitles", label: "Subtitles", icon: Subtitles },
    { id: "settings-controls", label: "Controls", icon: Keyboard },
    { id: "settings-api", label: "API Configuration", icon: KeyRound },
    { id: "settings-torrents", label: "Downloads", icon: Download },
    { id: "settings-yts", label: "Search Providers", icon: Globe },
    { id: "settings-data", label: "Import & Export", icon: Upload },
    ...(showDebuggingSettings
      ? [{ id: "settings-debugging", label: "Debugging", icon: Bug }]
      : []),
    { id: "settings-updates", label: "Updates & Support", icon: RefreshCw },
  ] as const;

  const scrollContainerRef = useRef<HTMLDivElement>(null);

  const scrollToSettingsSection = (id: string) => {
    setActiveSection(id);
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const handleSettingsScroll = () => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const containerTop = container.getBoundingClientRect().top;
    const threshold = containerTop + 120;
    let currentId: string = settingsNavItems[0].id;
    for (const item of settingsNavItems) {
      const el = document.getElementById(item.id);
      if (!el) continue;
      if (el.getBoundingClientRect().top <= threshold) {
        currentId = item.id;
      }
    }
    if (container.scrollTop + container.clientHeight >= container.scrollHeight - 24) {
      currentId = settingsNavItems[settingsNavItems.length - 1].id;
    }
    setActiveSection((prev) => (prev === currentId ? prev : currentId));
  };

  return (
    <div className="flex h-full w-full overflow-hidden">
      <aside className="flex w-64 shrink-0 flex-col border-r border-[hsl(var(--border))] px-3 py-4 overflow-y-auto">
        <nav className="space-y-1">
          {settingsNavItems.map((sec) => {
            const Icon = sec.icon;
            const isActive = activeSection === sec.id;
            return (
              <button
                key={sec.id}
                type="button"
                onClick={() => scrollToSettingsSection(sec.id)}
                className={`flex h-9 w-full items-center gap-2.5 rounded-lg border px-3 text-sm font-medium transition-colors cursor-pointer ${
                  isActive
                    ? "border-white/[0.06] bg-gradient-to-b from-white/[0.06] to-white/[0.02] text-[hsl(var(--foreground))] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                    : "border-transparent text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/50 hover:text-[hsl(var(--foreground))]"
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" strokeWidth={1.5} />
                <span className="truncate">{sec.label}</span>
              </button>
            );
          })}
        </nav>
      </aside>

      <div
        ref={scrollContainerRef}
        onScroll={handleSettingsScroll}
        className="min-w-0 flex-1 overflow-y-auto px-8 pt-10 pb-16"
      >
      <div className="mx-auto max-w-3xl space-y-16 pb-12">
      {/* Profiles */}
      <div id="settings-profiles" className="scroll-mt-10 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
              <Users className="h-3.5 w-3.5" />
              Profiles
            </h2>
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              Each profile has its own library, watch tracking, diary, and folders. API keys are shared.
            </p>
          </div>
          {onOpenAddProfile && (
            <Button type="button" variant="outline" size="sm" onClick={onOpenAddProfile}>
              <UserPlus className="h-3.5 w-3.5" />
              Add Profile
            </Button>
          )}
        </div>

        <div className="divide-y divide-[hsl(var(--border))] rounded-lg border border-[hsl(var(--border))]">
          {(profilesManifest?.profiles ?? []).map((prof) => {
            const isActive = prof.id === profilesManifest?.active_profile_id;
            const canDelete = (profilesManifest?.profiles.length ?? 0) > 1;
            const isRenaming = renamingProfileId === prof.id;
            return (
              <div key={prof.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                <div className="min-w-0 flex-1">
                  {isRenaming ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        handleRenameProfile(prof.id);
                      }}
                      className="flex items-center gap-1.5"
                    >
                      <Input
                        autoFocus
                        value={renameProfileValue}
                        onChange={(e) => setRenameProfileValue(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") {
                            setRenamingProfileId(null);
                            setRenameProfileValue("");
                          }
                        }}
                        disabled={renamingProfileBusy}
                        className="h-8 max-w-xs text-sm"
                        placeholder="Profile name"
                      />
                      <Button
                        type="submit"
                        size="icon"
                        variant="outline"
                        className="h-8 w-8 text-emerald-400"
                        disabled={renamingProfileBusy || !renameProfileValue.trim()}
                      >
                        {renamingProfileBusy ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Check className="h-3.5 w-3.5" />
                        )}
                      </Button>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        className="h-8 w-8"
                        disabled={renamingProfileBusy}
                        onClick={() => {
                          setRenamingProfileId(null);
                          setRenameProfileValue("");
                        }}
                      >
                        <X className="h-3.5 w-3.5" />
                      </Button>
                    </form>
                  ) : (
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium text-[hsl(var(--foreground))]">
                        {prof.name}
                      </span>
                      {isActive && (
                        <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                          Active
                        </span>
                      )}
                    </div>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {!isActive && !isRenaming && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        if (onProfileChanged) {
                          onProfileChanged(() => api.switchProfile(prof.id));
                        }
                      }}
                    >
                      Switch
                    </Button>
                  )}
                  {!isRenaming && (
                    <Tooltip content="Rename profile" side="top">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                        onClick={() => {
                          setRenamingProfileId(prof.id);
                          setRenameProfileValue(prof.name);
                        }}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                    </Tooltip>
                  )}
                  <Tooltip
                    content={canDelete ? "Delete profile" : "Cannot delete the last profile"}
                    side="top"
                  >
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      disabled={!canDelete}
                      className="h-8 w-8 text-rose-400 hover:bg-rose-500/15 hover:text-rose-300 disabled:opacity-40"
                      onClick={() => setDeleteProfileTarget(prof)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </Tooltip>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Folders & Scan */}
      <div id="settings-folders" className="scroll-mt-10 space-y-8">
      <section className="space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
              <Film className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
              <span>Movie Folders</span>
            </h2>
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              All videos inside these folders are scanned strictly as Movies.
            </p>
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
                    onClick={() => setDeleteFolderTarget({ id: f.id, path: f.path })}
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
      <section className="space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
              <Tv className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
              <span>TV Show Folders</span>
            </h2>
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              Episodes inside subfolders are grouped by show name and matched as TV Series.
            </p>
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
                    onClick={() => setDeleteFolderTarget({ id: f.id, path: f.path })}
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
        <section className="space-y-3">
          <div>
            <h2 className="text-xs font-semibold uppercase tracking-wider text-amber-400">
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
                    onClick={() => setDeleteFolderTarget({ id: f.id, path: f.path })}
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
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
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
        </div>

        {scanResult && (
          <span className="text-xs text-emerald-400">
            Found {scanResult.files_found} files • {scanResult.new_files} new •{" "}
            {scanResult.tmdb_matched} matched on TMDB
          </span>
        )}
      </div>
      </div>

      {/* Library & Playback */}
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

        {/* Subtitles (SubDL) */}
        <div id="settings-subtitles" className="scroll-mt-6 space-y-5">
          <div className="space-y-1">
            <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
              <Subtitles className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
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

        {/* Subtitle style — built-in player (C5) */}
        <div id="settings-subtitle-style" className="scroll-mt-6 space-y-4">
          <div className="space-y-1">
            <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
              <Subtitles className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
              Subtitle Style — Built-in Player
            </h2>
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              Applied live to the built-in player, and editable from the player's subtitle panel too. Plain-text subtitles (SRT, VTT) always follow these controls; ASS/SSA tracks follow them according to the override mode below. The preview uses your configured subtitle languages.
            </p>
          </div>
          <SubtitleStyleControls
            value={subtitleStyle}
            onChange={(patch) => setSubtitleStyle((prev) => ({ ...prev, ...patch }))}
            onReset={() => setSubtitleStyle(SUBTITLE_STYLE_DEFAULTS)}
            languageSetting={subtitleLanguage}
          />
        </div>

        {/* Controls — built-in player keyboard & mouse (E1/E3). Each block carries
            its own Settings-style heading; no outer card or extra title. */}
        <div id="settings-controls" className="scroll-mt-6 space-y-10">
          <PlayerShortcutsSettings
            overrides={playerShortcuts}
            onChange={setPlayerShortcuts}
          />
          <PlayerMouseSettings
            overrides={playerMouseButtons}
            onChange={setPlayerMouseButtons}
          />
        </div>

        {/* API Configuration — TMDB metadata key + optional Gemini key in one
            section (Round 4): previously TMDB lived under Library & Playback
            and Gemini under a separate "AI Companion" section. */}
        <div id="settings-api" className="scroll-mt-6 space-y-5">
          <div className="space-y-1">
            <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
              <KeyRound className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
              API Configuration
            </h2>
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              API keys for TMDB metadata matching and the optional AI Companion mood recommendations.
            </p>
          </div>

          {/* TMDB API key */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-2 text-sm font-medium">
                <KeyRound className="h-4 w-4 text-[hsl(var(--muted-foreground))]" strokeWidth={1.5} />
                Custom TMDB API Key
              </label>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => openUrl("https://www.themoviedb.org/settings/api")}
                  className="inline-flex items-center gap-1 text-xs font-medium text-[hsl(var(--primary))] hover:underline cursor-pointer"
                >
                  Get a free TMDB API key
                  <ExternalLink className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  role="switch"
                  aria-checked={useCustomTmdbKey}
                  aria-label="Use custom TMDB API key"
                  onClick={() => setUseCustomTmdbKey((v) => !v)}
                  className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                    useCustomTmdbKey ? "bg-[hsl(var(--primary))]" : "bg-zinc-700"
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                      useCustomTmdbKey ? "translate-x-4" : "translate-x-0.5"
                    }`}
                  />
                </button>
              </div>
            </div>
            <Input
              type="password"
              value={tmdbKey}
              disabled={!useCustomTmdbKey}
              onChange={(e) => setTmdbKey(e.target.value)}
              placeholder="Paste your TMDB API key..."
              className={!useCustomTmdbKey ? "opacity-50" : undefined}
            />
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              {useCustomTmdbKey
                ? "Using your custom TMDB API key directly. Toggle off anytime to use Watchflow's built-in proxy without erasing your key."
                : "Using Watchflow's built-in cached TMDB proxy. Enable the switch above to use your saved custom key instead."}
            </p>
          </div>

          {/* Gemini API key (AI Companion) */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-2 text-sm font-medium">
                <MessageSquare className="h-4 w-4 text-[hsl(var(--muted-foreground))]" strokeWidth={1.5} />
                Gemini API Key
              </label>
              <button
                type="button"
                onClick={() => openUrl("https://aistudio.google.com/apikey")}
                className="inline-flex items-center gap-1 text-xs font-medium text-[hsl(var(--primary))] hover:underline cursor-pointer"
              >
                Get a free Gemini API key
                <ExternalLink className="h-3 w-3" />
              </button>
            </div>
            <Input
              type="password"
              value={geminiKey}
              onChange={(e) => setGeminiKey(e.target.value)}
              placeholder="Paste your Gemini API key..."
            />
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              Optional. Enables AI Companion mood-based recommendations from your library.
            </p>
          </div>
        </div>

        {/* Downloads & Torrents */}
        <div id="settings-torrents" className="scroll-mt-6 space-y-5">
          <div className="space-y-1">
            <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
              <Download className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
              Downloads &amp; Torrents
            </h2>
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              Built-in torrent engine settings, speed presets, and file handling.
            </p>
          </div>

          <div className="space-y-4">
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
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))]/50 px-3.5 py-2.5">
              <div>
                <p className="text-xs font-medium text-[hsl(var(--foreground))]">
                  Release Notification Quality
                </p>
                <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                  Only notify for Notifying titles when a torrent matches this quality.
                </p>
              </div>
              <Select
                size="sm"
                value={notificationQuality}
                onChange={(e) =>
                  setNotificationQuality(
                    e.target.value as "any" | "720p+" | "1080p+" | "1080p" | "2160p" | "720p",
                  )
                }
              >
                <option value="any">Any quality</option>
                <option value="720p+">720p or higher</option>
                <option value="1080p+">1080p or higher</option>
                <option value="1080p">1080p only</option>
                <option value="2160p">4K (2160p) only</option>
                <option value="720p">720p only</option>
              </Select>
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
          </div>
        </div>

        {/* Search Providers */}
        <div id="settings-yts" className="scroll-mt-6 space-y-5">
          <div className="space-y-1">
            <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
              <Globe className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
              Search Providers
            </h2>
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              Configure YTS, EZTV, Akwam (Arabic movies &amp; series), and optional Torznab indexers (APIBay is enabled automatically).
            </p>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <label className="flex items-center gap-2 text-xs font-medium text-[hsl(var(--muted-foreground))]">
                <Globe className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
                YTS Mirror URL(s) (Movies)
              </label>
              <Input
                value={ytsBaseUrl}
                onChange={(e) => setYtsBaseUrl(e.target.value)}
                placeholder="https://yts.pw, https://yts.mx"
              />
              <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                Comma-separated custom mirrors optional; built-in fallbacks are tried automatically.
              </p>
            </div>
            <div className="space-y-2">
              <label className="flex items-center gap-2 text-xs font-medium text-[hsl(var(--muted-foreground))]">
                <Globe className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
                EZTV Mirror URL(s) (TV Shows)
              </label>
              <Input
                value={eztvBaseUrl}
                onChange={(e) => setEztvBaseUrl(e.target.value)}
                placeholder="https://eztvx.to, https://eztv.re"
              />
              <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                Comma-separated custom mirrors optional; built-in fallbacks are tried automatically.
              </p>
            </div>
            <div className="space-y-2 sm:col-span-2">
              <label className="flex items-center gap-2 text-xs font-medium text-[hsl(var(--muted-foreground))]">
                <Globe className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
                Akwam Mirror URL(s) (Arabic Movies &amp; Series)
              </label>
              <Input
                value={akwamBaseUrl}
                onChange={(e) => setAkwamBaseUrl(e.target.value)}
                placeholder="https://akwam.ss"
              />
              <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                Direct HTTP/HLS source with Arabic titles. Comma-separated mirrors optional; built-in fallbacks are tried automatically.
              </p>
            </div>
          </div>

          <div className="space-y-3 pt-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold text-[hsl(var(--foreground))]">
                  Torznab Indexer (Optional — Prowlarr / Jackett)
                </h3>
                <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                  Search additional movie &amp; TV indexers directly.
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

          <div className="mt-5 space-y-3 border-t border-[hsl(var(--border))] pt-4">
            <div>
              <h3 className="text-sm font-medium text-[hsl(var(--foreground))]">
                Stremio Addons (Optional)
              </h3>
              <p className="text-xs text-[hsl(var(--muted-foreground))]">
                Paste any Stremio addon manifest URL (e.g. StreamYou or Torrentio) to include its torrent and direct HTTP/HLS streams in search results. Akwam is built in, so no add-on is required for Arabic titles.
              </p>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                value={newStremioUrl}
                onChange={(e) => setNewStremioUrl(e.target.value)}
                placeholder="https://example-addon.com/manifest.json"
                className="flex-1"
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={stremioAdding || !newStremioUrl.trim()}
                onClick={async () => {
                  setStremioAdding(true);
                  setStremioStatus(null);
                  try {
                    const addon = await api.testStremioAddon(newStremioUrl.trim());
                    setStremioAddons((prev) => {
                      const filtered = prev.filter((a) => a.manifest_url !== addon.manifest_url);
                      return [...filtered, addon];
                    });
                    setNewStremioUrl("");
                    setStremioStatus({ ok: true, text: `Added "${addon.name}"` });
                  } catch (err) {
                    setStremioStatus({ ok: false, text: String(err) });
                  } finally {
                    setStremioAdding(false);
                  }
                }}
              >
                {stremioAdding ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                Add Addon
              </Button>
            </div>
            {stremioStatus && (
              <p className={`text-xs ${stremioStatus.ok ? "text-emerald-400" : "text-red-400"}`}>
                {stremioStatus.text}
              </p>
            )}
            {stremioAddons.length > 0 && (
              <div className="space-y-2">
                {stremioAddons.map((addon) => (
                  <div
                    key={addon.manifest_url}
                    className="flex items-center justify-between gap-3 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card)/0.5)] px-3 py-2"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-medium text-[hsl(var(--foreground))]">
                        {addon.name}
                      </p>
                      <p className="truncate text-[11px] text-[hsl(var(--muted-foreground))]">
                        {addon.manifest_url}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          setStremioAddons((prev) =>
                            prev.map((a) =>
                              a.manifest_url === addon.manifest_url
                                ? { ...a, enabled: !a.enabled }
                                : a,
                            ),
                          )
                        }
                        className={`rounded px-2 py-1 text-[11px] font-medium transition ${
                          addon.enabled
                            ? "bg-emerald-500/20 text-emerald-300"
                            : "bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))]"
                        }`}
                      >
                        {addon.enabled ? "Enabled" : "Disabled"}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setStremioAddons((prev) =>
                            prev.filter((a) => a.manifest_url !== addon.manifest_url),
                          )
                        }
                        className="rounded px-2 py-1 text-[11px] text-red-400 hover:bg-red-500/10"
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

      {/* Import & Export */}
      <div id="settings-data" className="scroll-mt-6 space-y-6">
        <SettingsDataTab onNotify={(msg) => setMessage(msg)} />
      </div>

      {/* Debugging (development builds only) */}
      {showDebuggingSettings && (
        <div id="settings-debugging" className="scroll-mt-6 space-y-3">
          <div>
            <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
              <Bug className="h-3.5 w-3.5" />
              Debugging
            </h2>
            <p className="mt-0.5 text-xs text-[hsl(var(--muted-foreground))]">
              Destructive library reset and diagnostic tools for troubleshooting or testing.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-1">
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
                Reset &amp; Re-scan All
              </Button>
            </Tooltip>
          </div>
        </div>
      )}

      {/* App Updates & Support */}
      <div id="settings-updates" className="scroll-mt-6 space-y-10">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-xs font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">Updates</h2>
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
                    const { installAppUpdate } = await import("../lib/api");
                    await installAppUpdate(availableUpdate);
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
      <div className="space-y-4">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">Support &amp; Donations</h3>
          <p className="text-xs text-[hsl(var(--muted-foreground))]">
            Questions, bug reports, suggestions, or want to support Watchflow?
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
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

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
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
      </div>
      </div>
      <Toast message={message} />

      <DeleteConfirmDialog
        open={deleteProfileTarget !== null}
        busy={deletingProfile}
        title="Delete Profile?"
        description={
          deleteProfileTarget
            ? `This will permanently delete "${deleteProfileTarget.name}" and its entire library, watch history, and settings.`
            : ""
        }
        deleteFilesLabel="Delete Profile"
        onOpenChange={(o) => {
          if (!o) setDeleteProfileTarget(null);
        }}
        onDeleteFiles={async () => {
          if (!deleteProfileTarget) return;
          setDeletingProfile(true);
          try {
            const targetId = deleteProfileTarget.id;
            const isActive = targetId === profilesManifest?.active_profile_id;
            setDeleteProfileTarget(null);
            if (isActive && onProfileChanged) {
              await onProfileChanged(() => api.deleteProfile(targetId));
            } else {
              await api.deleteProfile(targetId);
              await queryClient.invalidateQueries({ queryKey: ["profiles"] });
            }
          } finally {
            setDeletingProfile(false);
          }
        }}
      />

      <DeleteConfirmDialog
        open={deleteFolderTarget !== null}
        busy={deletingFolder}
        title="Remove Folder?"
        description={
          deleteFolderTarget
            ? `Remove "${deleteFolderTarget.path}" from watched folders and clear its indexed items from this profile?`
            : ""
        }
        deleteFilesLabel="Remove Folder"
        onOpenChange={(o) => {
          if (!o) setDeleteFolderTarget(null);
        }}
        onDeleteFiles={async () => {
          if (!deleteFolderTarget) return;
          setDeletingFolder(true);
          try {
            await handleRemoveFolder(deleteFolderTarget.id);
            setDeleteFolderTarget(null);
          } finally {
            setDeletingFolder(false);
          }
        }}
      />
    </div>
    </div>
  );
}
