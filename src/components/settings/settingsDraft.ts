import type { AppSettings, StremioAddonConfig } from "../../types";
import {
  SUBTITLE_STYLE_DEFAULTS,
  type SubtitleStyle,
} from "../../lib/subtitles/style.ts";
import { resolveMouseKeymap } from "../../lib/player/mouse.ts";

/**
 * Settings form draft: one owner for defaults, hydration/normalization from
 * `AppSettings`, payload serialization and the debounced autosave.
 *
 * Runtime-import alias-free (type imports from `@/types` are erased) so
 * `scripts/check-settings-draft.mjs` can load it with
 * `node --experimental-strip-types`.
 */

export type SettingsNotificationQuality = AppSettings["notification_quality"];

export interface SettingsDraft {
  tmdbKey: string;
  useCustomTmdbKey: boolean;
  playerPath: string;
  playerMode: "builtin" | "external";
  autoApplyFolderPosters: boolean;
  geminiKey: string;
  defaultDownloadDir: string;
  dlSpeedLimitKbps: number;
  ulSpeedLimitKbps: number;
  speedProfile: "low" | "medium" | "high";
  speedLowDlKbps: number;
  speedLowUlKbps: number;
  speedMediumDlKbps: number;
  speedMediumUlKbps: number;
  speedHighDlKbps: number;
  speedHighUlKbps: number;
  closeToTray: boolean;
  torznabUrl: string;
  torznabApiKey: string;
  stremioAddons: StremioAddonConfig[];
  subtitleLanguage: string;
  autoDownloadSubtitles: boolean;
  subtitleDownloadMode: "both" | "fallback";
  subdlApiKey: string;
  subtitleStyle: SubtitleStyle;
  notificationQuality: SettingsNotificationQuality;
  showMoodFilter: boolean;
  autoNotifyUpNext: boolean;
  playerShortcuts: Record<string, string>;
  playerMouseButtons: Record<string, string>;
}

export type SettingsDraftUpdate =
  | Partial<SettingsDraft>
  | ((draft: SettingsDraft) => Partial<SettingsDraft>);

/** Fixed payload fields that are not editable in the Settings page. */
const FIXED_GEMINI_MODEL = "gemini-3.5-flash-lite";

export function defaultSettingsDraft(): SettingsDraft {
  return {
    tmdbKey: "",
    useCustomTmdbKey: false,
    playerPath: "",
    playerMode: "external",
    autoApplyFolderPosters: false,
    geminiKey: "",
    defaultDownloadDir: "",
    dlSpeedLimitKbps: 0,
    ulSpeedLimitKbps: 0,
    speedProfile: "high",
    speedLowDlKbps: 256,
    speedLowUlKbps: 256,
    speedMediumDlKbps: 2048,
    speedMediumUlKbps: 2048,
    speedHighDlKbps: 0,
    speedHighUlKbps: 0,
    closeToTray: true,
    torznabUrl: "",
    torznabApiKey: "",
    stremioAddons: [],
    subtitleLanguage: "Arabic,English",
    autoDownloadSubtitles: false,
    subtitleDownloadMode: "both",
    subdlApiKey: "",
    subtitleStyle: { ...SUBTITLE_STYLE_DEFAULTS },
    notificationQuality: "any",
    showMoodFilter: false,
    autoNotifyUpNext: false,
    playerShortcuts: {},
    playerMouseButtons: { ...resolveMouseKeymap() },
  };
}

function normalizeNotificationQuality(
  value: AppSettings["notification_quality"],
): SettingsNotificationQuality {
  return value === "720p+" ||
    value === "1080p+" ||
    value === "1080p" ||
    value === "2160p" ||
    value === "720p"
    ? value
    : "any";
}

function normalizeSubtitleStyle(settings: AppSettings): SubtitleStyle {
  return {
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
}

/** Turns the saved `AppSettings` record into editable draft state. */
export function hydrateSettingsDraft(settings: AppSettings): SettingsDraft {
  return {
    tmdbKey: settings.tmdb_api_key,
    useCustomTmdbKey: Boolean(settings.use_custom_tmdb_key),
    playerPath: settings.player_path,
    playerMode: settings.player_mode === "builtin" ? "builtin" : "external",
    autoApplyFolderPosters: settings.auto_apply_folder_posters,
    geminiKey: settings.gemini_api_key,
    defaultDownloadDir: settings.default_download_dir || "",
    dlSpeedLimitKbps: settings.dl_speed_limit_kbps ?? 0,
    ulSpeedLimitKbps: settings.ul_speed_limit_kbps ?? 0,
    speedProfile:
      settings.speed_profile === "low" || settings.speed_profile === "medium"
        ? settings.speed_profile
        : "high",
    speedLowDlKbps: settings.speed_low_dl_kbps ?? 256,
    speedLowUlKbps: settings.speed_low_ul_kbps ?? 256,
    speedMediumDlKbps: settings.speed_medium_dl_kbps ?? 2048,
    speedMediumUlKbps: settings.speed_medium_ul_kbps ?? 2048,
    speedHighDlKbps: settings.speed_high_dl_kbps ?? 0,
    speedHighUlKbps: settings.speed_high_ul_kbps ?? 0,
    closeToTray: settings.close_to_tray ?? true,
    torznabUrl: settings.torznab_url || "",
    torznabApiKey: settings.torznab_api_key || "",
    stremioAddons: settings.stremio_addons || [],
    subtitleLanguage: settings.subtitle_language || "Arabic,English",
    autoDownloadSubtitles: Boolean(settings.auto_download_subtitles),
    subtitleDownloadMode: settings.subtitle_download_mode === "fallback" ? "fallback" : "both",
    subdlApiKey: settings.subdl_api_key || "",
    subtitleStyle: normalizeSubtitleStyle(settings),
    notificationQuality: normalizeNotificationQuality(settings.notification_quality),
    showMoodFilter: Boolean(settings.show_mood_filter),
    autoNotifyUpNext: Boolean(settings.auto_notify_up_next),
    playerShortcuts: settings.player_shortcuts ?? {},
    playerMouseButtons: { ...resolveMouseKeymap(settings.player_mouse_buttons) },
  };
}

/** Builds the `save_settings` payload from the draft (same key order as before). */
export function settingsPayloadFromDraft(draft: SettingsDraft): AppSettings {
  const style = draft.subtitleStyle;
  return {
    tmdb_api_key: draft.tmdbKey,
    use_custom_tmdb_key: draft.useCustomTmdbKey,
    player_path: draft.playerPath,
    player_mode: draft.playerMode,
    auto_apply_folder_posters: draft.autoApplyFolderPosters,
    gemini_api_key: draft.geminiKey,
    gemini_model: FIXED_GEMINI_MODEL,
    torrent_engine: "builtin",
    default_download_dir: draft.defaultDownloadDir,
    dl_speed_limit_kbps: draft.dlSpeedLimitKbps,
    ul_speed_limit_kbps: draft.ulSpeedLimitKbps,
    speed_profile: draft.speedProfile,
    speed_low_dl_kbps: draft.speedLowDlKbps,
    speed_low_ul_kbps: draft.speedLowUlKbps,
    speed_medium_dl_kbps: draft.speedMediumDlKbps,
    speed_medium_ul_kbps: draft.speedMediumUlKbps,
    speed_high_dl_kbps: draft.speedHighDlKbps,
    speed_high_ul_kbps: draft.speedHighUlKbps,
    close_to_tray: draft.closeToTray,
    torznab_url: draft.torznabUrl,
    torznab_api_key: draft.torznabApiKey,
    qbt_url: "",
    qbt_username: "",
    qbt_password: "",
    subtitle_language: draft.subtitleLanguage,
    auto_download_subtitles: draft.autoDownloadSubtitles,
    subtitle_download_mode: draft.subtitleDownloadMode,
    subtitle_font: style.font,
    subtitle_font_size: style.fontSize,
    subtitle_color: style.color,
    subtitle_outline_size: style.outlineSize,
    subtitle_outline_color: style.outlineColor,
    subtitle_background_color: style.backgroundColor,
    subtitle_background_opacity: style.backgroundOpacity,
    subtitle_position: style.position,
    subtitle_bold: style.bold,
    subtitle_italic: style.italic,
    subtitle_ass_override: style.assOverride,
    subdl_api_key: draft.subdlApiKey,
    notification_quality: draft.notificationQuality,
    show_mood_filter: draft.showMoodFilter,
    auto_notify_up_next: draft.autoNotifyUpNext,
    stremio_addons: draft.stremioAddons,
    player_shortcuts: draft.playerShortcuts,
    player_mouse_buttons: draft.playerMouseButtons,
  };
}

/** Canonical string used to decide whether the draft differs from what was saved. */
export function serializeSettingsDraft(draft: SettingsDraft): string {
  return JSON.stringify(settingsPayloadFromDraft(draft));
}

export interface SettingsAutosaveTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const DEFAULT_TIMERS: SettingsAutosaveTimers = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface SettingsAutosaveOptions {
  save: (payload: AppSettings) => void | Promise<void>;
  /** Runs after a successful save (cache invalidation, wishlist refresh). */
  afterSave?: (
    payload: AppSettings,
    info: { notificationQualityChanged: boolean },
  ) => void | Promise<void>;
  onSaved?: () => void;
  /** Called when saving (or `afterSave`) fails; errors are no longer swallowed. */
  onError?: (error: unknown) => void;
  timers?: SettingsAutosaveTimers;
  delayMs?: number;
}

export interface SettingsAutosave {
  /** Marks the draft loaded from the server as the saved baseline. */
  hydrate(draft: SettingsDraft): void;
  /** Debounces a save when the draft differs from the saved baseline. */
  schedule(draft: SettingsDraft): void;
  /** Immediately saves any pending debounced draft. */
  flush(): Promise<void>;
  /** Whether a debounced save is currently waiting to run. */
  isPending(): boolean;
  /** Re-enables scheduling after `dispose()` (e.g. React StrictMode remount). */
  resume(): void;
  cancel(): void;
  dispose(): void;
  savedJson(): string | null;
}

export const SETTINGS_AUTOSAVE_DELAY_MS = 450;

export function createSettingsAutosave(options: SettingsAutosaveOptions): SettingsAutosave {
  const timers = options.timers ?? DEFAULT_TIMERS;
  const delayMs = options.delayMs ?? SETTINGS_AUTOSAVE_DELAY_MS;
  let lastSavedJson: string | null = null;
  let lastNotificationQuality: string | null = null;
  let pending = false;
  let pendingHandle: unknown = null;
  let pendingDraft: SettingsDraft | null = null;
  let disposed = false;

  function cancel() {
    if (pending) {
      timers.clearTimeout(pendingHandle);
      pending = false;
      pendingHandle = null;
      pendingDraft = null;
    }
  }

  async function commit(draft: SettingsDraft, serialized: string) {
    const payload = settingsPayloadFromDraft(draft);
    try {
      await options.save(payload);
      lastSavedJson = serialized;
      const qualityChanged =
        lastNotificationQuality !== null &&
        lastNotificationQuality !== payload.notification_quality;
      lastNotificationQuality = payload.notification_quality;
      await options.afterSave?.(payload, { notificationQualityChanged: qualityChanged });
      options.onSaved?.();
    } catch (error) {
      options.onError?.(error);
    }
  }

  function hydrate(draft: SettingsDraft) {
    cancel();
    lastSavedJson = serializeSettingsDraft(draft);
    lastNotificationQuality = draft.notificationQuality;
  }

  function schedule(draft: SettingsDraft) {
    if (disposed) return;
    cancel();
    if (lastSavedJson === null) return;
    const serialized = serializeSettingsDraft(draft);
    if (serialized === lastSavedJson) return;

    pending = true;
    pendingDraft = draft;
    pendingHandle = timers.setTimeout(() => {
      pending = false;
      pendingHandle = null;
      pendingDraft = null;
      return commit(draft, serialized);
    }, delayMs);
  }

  async function flush() {
    if (disposed || !pending || pendingDraft === null) return;
    const targetDraft = pendingDraft;
    const serialized = serializeSettingsDraft(targetDraft);
    cancel();
    await commit(targetDraft, serialized);
  }

  function resume() {
    disposed = false;
  }

  function dispose() {
    disposed = true;
    cancel();
  }

  return {
    hydrate,
    schedule,
    flush,
    isPending: () => pending,
    resume,
    cancel,
    dispose,
    savedJson: () => lastSavedJson,
  };
}
