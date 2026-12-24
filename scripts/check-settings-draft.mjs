// Settings draft module check (no test runner needed). Usage: npm run check:settings
import {
  SETTINGS_AUTOSAVE_DELAY_MS,
  createSettingsAutosave,
  defaultSettingsDraft,
  hydrateSettingsDraft,
  serializeSettingsDraft,
  settingsPayloadFromDraft,
} from "../src/components/settings/settingsDraft.ts";
import { resolveMouseKeymap } from "../src/lib/player/mouse.ts";

let passed = 0;
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    console.error(`FAIL ${label}\n  expected ${e}\n  actual   ${a}`);
    process.exit(1);
  }
  passed += 1;
}
function fullSettings(over = {}) {
  return {
    tmdb_api_key: "tmdb-key",
    use_custom_tmdb_key: true,
    player_path: "C:/Program Files/VLC/vlc.exe",
    player_mode: "builtin",
    auto_apply_folder_posters: true,
    gemini_api_key: "gem-key",
    gemini_model: "stale-model",
    torrent_engine: "qbittorrent",
    default_download_dir: "D:/Downloads",
    dl_speed_limit_kbps: 123,
    ul_speed_limit_kbps: 456,
    speed_profile: "low",
    speed_low_dl_kbps: 111,
    speed_low_ul_kbps: 222,
    speed_medium_dl_kbps: 333,
    speed_medium_ul_kbps: 444,
    speed_high_dl_kbps: 555,
    speed_high_ul_kbps: 666,
    close_to_tray: false,
    torznab_url: "http://127.0.0.1:9696/1/api",
    torznab_api_key: "tkey",
    qbt_url: "http://qbt",
    qbt_username: "admin",
    qbt_password: "secret",
    subtitle_language: "English,Spanish",
    auto_download_subtitles: true,
    subtitle_download_mode: "fallback",
    subtitle_font: "Inter",
    subtitle_font_size: 44,
    subtitle_color: "#AABBCC",
    subtitle_outline_size: 2.5,
    subtitle_outline_color: "#112233",
    subtitle_background_color: "#445566",
    subtitle_background_opacity: 55,
    subtitle_position: 80,
    subtitle_bold: true,
    subtitle_italic: true,
    subtitle_ass_override: "strip",
    subdl_api_key: "subdl-key",
    notification_quality: "1080p+",
    show_mood_filter: true,
    auto_notify_up_next: true,
    stremio_addons: [{ name: "Torrentio", manifest_url: "https://t/manifest.json", enabled: true }],
    player_shortcuts: { "cycle-subtitles": "KeyX" },
    player_mouse_buttons: { left: "toggle-mute", right: "nothing" },
    ...over,
  };
}

// ----- defaults -------------------------------------------------------------
const defaults = defaultSettingsDraft();
eq(defaults.tmdbKey, "", "default tmdbKey");
eq(defaults.useCustomTmdbKey, false, "default useCustomTmdbKey");
eq(defaults.playerPath, "", "default playerPath");
eq(defaults.playerMode, "external", "default playerMode");
eq(defaults.autoApplyFolderPosters, false, "default autoApplyFolderPosters");
eq(defaults.geminiKey, "", "default geminiKey");
eq(defaults.defaultDownloadDir, "", "default downloadDir");
eq(defaults.dlSpeedLimitKbps, 0, "default dl limit");
eq(defaults.ulSpeedLimitKbps, 0, "default ul limit");
eq(defaults.speedProfile, "high", "default speed profile");
eq(
  [
    defaults.speedLowDlKbps,
    defaults.speedLowUlKbps,
    defaults.speedMediumDlKbps,
    defaults.speedMediumUlKbps,
    defaults.speedHighDlKbps,
    defaults.speedHighUlKbps,
  ],
  [256, 256, 2048, 2048, 0, 0],
  "default speed preset values",
);
eq(defaults.closeToTray, true, "default closeToTray");
eq(defaults.torznabUrl, "", "default torznabUrl");
eq(defaults.torznabApiKey, "", "default torznabApiKey");
eq(defaults.stremioAddons, [], "default stremioAddons");
eq(defaults.subtitleLanguage, "Arabic,English", "default subtitleLanguage");
eq(defaults.autoDownloadSubtitles, false, "default autoDownloadSubtitles");
eq(defaults.subtitleDownloadMode, "both", "default subtitleDownloadMode");
eq(defaults.subdlApiKey, "", "default subdlApiKey");
eq(defaults.notificationQuality, "any", "default notificationQuality");
eq(defaults.showMoodFilter, false, "default showMoodFilter");
eq(defaults.autoNotifyUpNext, false, "default autoNotifyUpNext");
eq(defaults.playerShortcuts, {}, "default playerShortcuts");
eq(defaults.playerMouseButtons, resolveMouseKeymap(), "default playerMouseButtons");
eq(
  defaults.subtitleStyle,
  {
    font: "",
    fontSize: 38,
    color: "#ffffff",
    outlineSize: 1.65,
    outlineColor: "#000000",
    backgroundColor: "#000000",
    backgroundOpacity: 69,
    position: 100,
    bold: false,
    italic: false,
    assOverride: "force",
  },
  "default subtitleStyle",
);
// fresh objects each call (no shared mutation)
const d1 = defaultSettingsDraft();
d1.subtitleStyle.font = "Mutated";
d1.playerMouseButtons.left = "stop";
eq(defaultSettingsDraft().subtitleStyle.font, "", "defaults subtitleStyle is a fresh object");
eq(defaultSettingsDraft().playerMouseButtons.left, "play-pause", "defaults mouse keymap is fresh");
eq(defaultSettingsDraft().playerMouseButtons, resolveMouseKeymap(), "defaults mouse keymap matches resolver");

// ----- hydrate: full valid settings ----------------------------------------
const full = fullSettings();
const hydrated = hydrateSettingsDraft(full);
eq(hydrated.tmdbKey, "tmdb-key", "hydrate tmdbKey");
eq(hydrated.useCustomTmdbKey, true, "hydrate useCustomTmdbKey");
eq(hydrated.playerPath, "C:/Program Files/VLC/vlc.exe", "hydrate playerPath");
eq(hydrated.playerMode, "builtin", "hydrate playerMode");
eq(hydrated.autoApplyFolderPosters, true, "hydrate autoApplyFolderPosters");
eq(hydrated.geminiKey, "gem-key", "hydrate geminiKey");
eq(hydrated.defaultDownloadDir, "D:/Downloads", "hydrate defaultDownloadDir");
eq(
  [
    hydrated.dlSpeedLimitKbps,
    hydrated.ulSpeedLimitKbps,
    hydrated.speedProfile,
    hydrated.speedLowDlKbps,
    hydrated.speedLowUlKbps,
    hydrated.speedMediumDlKbps,
    hydrated.speedMediumUlKbps,
    hydrated.speedHighDlKbps,
    hydrated.speedHighUlKbps,
  ],
  [123, 456, "low", 111, 222, 333, 444, 555, 666],
  "hydrate speed limits and profile",
);
eq(hydrated.closeToTray, false, "hydrate closeToTray");
eq(hydrated.torznabUrl, "http://127.0.0.1:9696/1/api", "hydrate torznabUrl");
eq(hydrated.torznabApiKey, "tkey", "hydrate torznabApiKey");
eq(hydrated.stremioAddons, full.stremio_addons, "hydrate stremioAddons");
eq(hydrated.subtitleLanguage, "English,Spanish", "hydrate subtitleLanguage");
eq(hydrated.autoDownloadSubtitles, true, "hydrate autoDownloadSubtitles");
eq(hydrated.subtitleDownloadMode, "fallback", "hydrate subtitleDownloadMode");
eq(hydrated.subdlApiKey, "subdl-key", "hydrate subdlApiKey");
eq(
  hydrated.subtitleStyle,
  {
    font: "Inter",
    fontSize: 44,
    color: "#aabbcc",
    outlineSize: 2.5,
    outlineColor: "#112233",
    backgroundColor: "#445566",
    backgroundOpacity: 55,
    position: 80,
    bold: true,
    italic: true,
    assOverride: "strip",
  },
  "hydrate subtitleStyle (colors lowercased)",
);
eq(hydrated.notificationQuality, "1080p+", "hydrate notificationQuality");
eq(hydrated.showMoodFilter, true, "hydrate showMoodFilter");
eq(hydrated.autoNotifyUpNext, true, "hydrate autoNotifyUpNext");
eq(hydrated.playerShortcuts, { "cycle-subtitles": "KeyX" }, "hydrate playerShortcuts");
eq(hydrated.playerMouseButtons, resolveMouseKeymap(full.player_mouse_buttons), "hydrate playerMouseButtons resolved");

// ----- hydrate: fallbacks / normalization ----------------------------------
const sparse = {
  tmdb_api_key: "k",
  use_custom_tmdb_key: false,
  player_path: "",
  player_mode: "something-else",
  auto_apply_folder_posters: false,
  gemini_api_key: "",
  default_download_dir: null,
  dl_speed_limit_kbps: null,
  ul_speed_limit_kbps: undefined,
  speed_profile: "turbo",
  speed_low_dl_kbps: undefined,
  speed_low_ul_kbps: 100,
  speed_medium_dl_kbps: null,
  speed_medium_ul_kbps: 1000,
  speed_high_dl_kbps: 5,
  speed_high_ul_kbps: 6,
  close_to_tray: undefined,
  torznab_url: null,
  torznab_api_key: undefined,
  subtitle_language: "",
  auto_download_subtitles: 1,
  subtitle_download_mode: "weird",
  subtitle_font: "  Arial  ",
  subtitle_font_size: 5,
  subtitle_color: "#ABCDEF",
  subtitle_outline_size: 99,
  subtitle_outline_color: "",
  subtitle_background_color: undefined,
  subtitle_background_opacity: 150,
  subtitle_position: -10,
  subtitle_bold: 1,
  subtitle_italic: 0,
  subtitle_ass_override: "bogus",
  subdl_api_key: null,
  notification_quality: "bogus",
  show_mood_filter: undefined,
  auto_notify_up_next: 1,
};
const h2 = hydrateSettingsDraft(sparse);
eq(h2.playerMode, "external", "hydrate fallback playerMode");
eq(h2.defaultDownloadDir, "", "hydrate fallback defaultDownloadDir");
eq(h2.dlSpeedLimitKbps, 0, "hydrate fallback dl limit");
eq(h2.ulSpeedLimitKbps, 0, "hydrate fallback ul limit");
eq(h2.speedProfile, "high", "hydrate fallback speedProfile");
eq(
  [
    h2.speedLowDlKbps,
    h2.speedLowUlKbps,
    h2.speedMediumDlKbps,
    h2.speedMediumUlKbps,
    h2.speedHighDlKbps,
    h2.speedHighUlKbps,
  ],
  [256, 100, 2048, 1000, 5, 6],
  "hydrate fallback speed presets keep stored numbers",
);
eq(h2.closeToTray, true, "hydrate fallback closeToTray");
eq(h2.torznabUrl, "", "hydrate fallback torznabUrl");
eq(h2.torznabApiKey, "", "hydrate fallback torznabApiKey");
eq(h2.stremioAddons, [], "hydrate fallback stremioAddons");
eq(h2.subtitleLanguage, "Arabic,English", "hydrate fallback subtitleLanguage");
eq(h2.autoDownloadSubtitles, true, "hydrate coerces autoDownloadSubtitles");
eq(h2.subtitleDownloadMode, "both", "hydrate fallback subtitleDownloadMode");
eq(h2.subdlApiKey, "", "hydrate fallback subdlApiKey");
eq(
  h2.subtitleStyle,
  {
    font: "Arial",
    fontSize: 12,
    color: "#abcdef",
    outlineSize: 12,
    outlineColor: "#000000",
    backgroundColor: "#000000",
    backgroundOpacity: 100,
    position: 0,
    bold: true,
    italic: false,
    assOverride: "force",
  },
  "hydrate clamps and normalizes subtitleStyle",
);
eq(h2.notificationQuality, "any", "hydrate fallback notificationQuality");
eq(h2.showMoodFilter, false, "hydrate falsy showMoodFilter");
eq(h2.autoNotifyUpNext, true, "hydrate coerces autoNotifyUpNext");
eq(h2.playerShortcuts, {}, "hydrate fallback playerShortcuts");
eq(h2.playerMouseButtons, resolveMouseKeymap(), "hydrate fallback playerMouseButtons");

// subtitle style upper clamp + ass override variants + quality variants
const hi = hydrateSettingsDraft(
  fullSettings({
    subtitle_font_size: 200,
    subtitle_outline_size: -3,
    subtitle_background_opacity: -5,
    subtitle_position: 500,
    subtitle_ass_override: "no",
    notification_quality: "2160p",
    speed_profile: "medium",
    player_mode: "external",
  }),
);
eq(hi.subtitleStyle.fontSize, 120, "hydrate subtitle fontSize upper clamp");
eq(hi.subtitleStyle.outlineSize, 0, "hydrate subtitle outlineSize lower clamp");
eq(hi.subtitleStyle.backgroundOpacity, 0, "hydrate subtitle backgroundOpacity lower clamp");
eq(hi.subtitleStyle.position, 100, "hydrate subtitle position upper clamp");
eq(hi.subtitleStyle.assOverride, "no", "hydrate subtitle assOverride no kept");
eq(hi.notificationQuality, "2160p", "hydrate notificationQuality 2160p kept");
eq(hi.speedProfile, "medium", "hydrate speedProfile medium kept");
eq(hi.playerMode, "external", "hydrate playerMode external kept");
for (const q of ["720p+", "1080p+", "1080p", "2160p", "720p", "any"]) {
  eq(
    hydrateSettingsDraft(fullSettings({ notification_quality: q })).notificationQuality,
    q,
    `hydrate notificationQuality ${q} kept`,
  );
}
for (const mode of ["no", "scale", "force", "strip"]) {
  eq(
    hydrateSettingsDraft(fullSettings({ subtitle_ass_override: mode })).subtitleStyle.assOverride,
    mode,
    `hydrate assOverride ${mode} kept`,
  );
}

// ----- payload --------------------------------------------------------------
const payload = settingsPayloadFromDraft(hydrated);
eq(
  Object.keys(payload),
  [
    "tmdb_api_key",
    "use_custom_tmdb_key",
    "player_path",
    "player_mode",
    "auto_apply_folder_posters",
    "gemini_api_key",
    "gemini_model",
    "torrent_engine",
    "default_download_dir",
    "dl_speed_limit_kbps",
    "ul_speed_limit_kbps",
    "speed_profile",
    "speed_low_dl_kbps",
    "speed_low_ul_kbps",
    "speed_medium_dl_kbps",
    "speed_medium_ul_kbps",
    "speed_high_dl_kbps",
    "speed_high_ul_kbps",
    "close_to_tray",
    "torznab_url",
    "torznab_api_key",
    "qbt_url",
    "qbt_username",
    "qbt_password",
    "subtitle_language",
    "auto_download_subtitles",
    "subtitle_download_mode",
    "subtitle_font",
    "subtitle_font_size",
    "subtitle_color",
    "subtitle_outline_size",
    "subtitle_outline_color",
    "subtitle_background_color",
    "subtitle_background_opacity",
    "subtitle_position",
    "subtitle_bold",
    "subtitle_italic",
    "subtitle_ass_override",
    "subdl_api_key",
    "notification_quality",
    "show_mood_filter",
    "auto_notify_up_next",
    "stremio_addons",
    "player_shortcuts",
    "player_mouse_buttons",
  ],
  "payload: key order matches the previous inline payload",
);
eq(payload.gemini_model, "gemini-3.5-flash-lite", "payload: fixed gemini_model");
eq(payload.torrent_engine, "builtin", "payload: fixed torrent_engine");
eq(payload.qbt_url, "", "payload: empty qbt_url");
eq(payload.qbt_username, "", "payload: empty qbt_username");
eq(payload.qbt_password, "", "payload: empty qbt_password");
eq(payload.tmdb_api_key, "tmdb-key", "payload: tmdb_key");
eq(payload.use_custom_tmdb_key, true, "payload: use_custom_tmdb_key");
eq(payload.player_path, "C:/Program Files/VLC/vlc.exe", "payload: player_path");
eq(payload.player_mode, "builtin", "payload: player_mode");
eq(payload.auto_apply_folder_posters, true, "payload: auto_apply_folder_posters");
eq(payload.gemini_api_key, "gem-key", "payload: gemini_api_key");
eq(payload.default_download_dir, "D:/Downloads", "payload: default_download_dir");
eq(
  [
    payload.dl_speed_limit_kbps,
    payload.ul_speed_limit_kbps,
    payload.speed_profile,
    payload.speed_low_dl_kbps,
    payload.speed_low_ul_kbps,
    payload.speed_medium_dl_kbps,
    payload.speed_medium_ul_kbps,
    payload.speed_high_dl_kbps,
    payload.speed_high_ul_kbps,
  ],
  [123, 456, "low", 111, 222, 333, 444, 555, 666],
  "payload: speed fields",
);
eq(payload.close_to_tray, false, "payload: close_to_tray");
eq(payload.torznab_url, "http://127.0.0.1:9696/1/api", "payload: torznab_url");
eq(payload.torznab_api_key, "tkey", "payload: torznab_api_key");
eq(payload.subtitle_language, "English,Spanish", "payload: subtitle_language");
eq(payload.auto_download_subtitles, true, "payload: auto_download_subtitles");
eq(payload.subtitle_download_mode, "fallback", "payload: subtitle_download_mode");
eq(payload.subtitle_font, "Inter", "payload: subtitle_font");
eq(payload.subtitle_font_size, 44, "payload: subtitle_font_size");
eq(payload.subtitle_color, "#aabbcc", "payload: subtitle_color");
eq(payload.subtitle_outline_size, 2.5, "payload: subtitle_outline_size");
eq(payload.subtitle_outline_color, "#112233", "payload: subtitle_outline_color");
eq(payload.subtitle_background_color, "#445566", "payload: subtitle_background_color");
eq(payload.subtitle_background_opacity, 55, "payload: subtitle_background_opacity");
eq(payload.subtitle_position, 80, "payload: subtitle_position");
eq(payload.subtitle_bold, true, "payload: subtitle_bold");
eq(payload.subtitle_italic, true, "payload: subtitle_italic");
eq(payload.subtitle_ass_override, "strip", "payload: subtitle_ass_override");
eq(payload.subdl_api_key, "subdl-key", "payload: subdl_api_key");
eq(payload.notification_quality, "1080p+", "payload: notification_quality");
eq(payload.show_mood_filter, true, "payload: show_mood_filter");
eq(payload.auto_notify_up_next, true, "payload: auto_notify_up_next");
eq(payload.stremio_addons, full.stremio_addons, "payload: stremio_addons passed through");
eq(payload.player_shortcuts, full.player_shortcuts, "payload: player_shortcuts");
eq(payload.player_mouse_buttons, hydrated.playerMouseButtons, "payload: player_mouse_buttons resolved");
// server-side fixed/extra fields are never echoed back
eq(settingsPayloadFromDraft(hydrateSettingsDraft(fullSettings({ gemini_model: "x", torrent_engine: "qbittorrent" }))).gemini_model, "gemini-3.5-flash-lite", "payload: old gemini_model replaced");
eq(settingsPayloadFromDraft(hydrateSettingsDraft(fullSettings({ torrent_engine: "qbittorrent" }))).torrent_engine, "builtin", "payload: old torrent_engine replaced");

// round trip: hydrate(payload) is stable
eq(hydrateSettingsDraft(payload), hydrated, "round-trip: hydrate(payload(hydrate(x))) === hydrate(x)");
eq(hydrateSettingsDraft(settingsPayloadFromDraft(h2)), h2, "round-trip: normalized sparse settings stable");
eq(
  serializeSettingsDraft(hydrated),
  JSON.stringify(settingsPayloadFromDraft(hydrated)),
  "serialize: canonical JSON of payload",
);
// baseline after hydration equals payload after hydration
eq(
  serializeSettingsDraft(hydrateSettingsDraft(full)),
  JSON.stringify(payload),
  "serialize: baseline JSON matches saved payload",
);

// ----- autosave controller --------------------------------------------------
function fakeTimers() {
  let next = 1;
  const pending = new Map();
  return {
    setTimeout(fn, ms) {
      const id = next++;
      pending.set(id, { fn, ms });
      return id;
    },
    clearTimeout(id) {
      pending.delete(id);
    },
    pendingCount: () => pending.size,
    pendingDelay: () => [...pending.values()][0]?.ms,
    async fireAll() {
      const entries = [...pending.values()];
      pending.clear();
      for (const entry of entries) await entry.fn();
    },
  };
}

const base = hydrateSettingsDraft(full);
const changed = { ...base, tmdbKey: "new-key" };

// schedules are ignored before hydrate
{
  const timers = fakeTimers();
  const saves = [];
  const autosave = createSettingsAutosave({
    save: (p) => {
      saves.push(p);
    },
    timers,
  });
  eq(autosave.savedJson(), null, "autosave: starts without baseline");
  autosave.schedule(changed);
  eq(timers.pendingCount(), 0, "autosave: no timer before hydrate");
  await timers.fireAll();
  eq(saves.length, 0, "autosave: no save before hydrate");
}

// hydrate baseline, same draft is a no-op
{
  const timers = fakeTimers();
  const saves = [];
  const autosave = createSettingsAutosave({
    save: (p) => {
      saves.push(p);
    },
    timers,
  });
  autosave.hydrate(base);
  eq(autosave.savedJson(), serializeSettingsDraft(base), "autosave: hydrate stores baseline JSON");
  autosave.schedule(base);
  eq(timers.pendingCount(), 0, "autosave: unchanged draft does not schedule");
  await timers.fireAll();
  eq(saves.length, 0, "autosave: unchanged draft does not save");
}

// debounce: only the last draft is saved after the delay
{
  const timers = fakeTimers();
  const saves = [];
  const afterSaves = [];
  let savedCount = 0;
  const autosave = createSettingsAutosave({
    save: async (p) => {
      saves.push(p);
    },
    afterSave: async (p, info) => {
      afterSaves.push([p.tmdb_api_key, info.notificationQualityChanged]);
    },
    onSaved: () => {
      savedCount += 1;
    },
    timers,
  });
  autosave.hydrate(base);
  const edit1 = { ...base, tmdbKey: "a" };
  const edit2 = { ...base, tmdbKey: "b" };
  const edit3 = { ...base, tmdbKey: "c" };
  autosave.schedule(edit1);
  eq(timers.pendingCount(), 1, "debounce: first edit schedules one timer");
  eq(timers.pendingDelay(), SETTINGS_AUTOSAVE_DELAY_MS, "debounce: delay is 450ms");
  autosave.schedule(edit2);
  eq(timers.pendingCount(), 1, "debounce: second edit replaces the timer");
  autosave.schedule(edit3);
  eq(timers.pendingCount(), 1, "debounce: third edit replaces the timer");
  eq(saves.length, 0, "debounce: nothing saved before the timer fires");
  await timers.fireAll();
  eq(saves.length, 1, "debounce: one save after the delay");
  eq(saves[0].tmdb_api_key, "c", "debounce: saves the latest draft");
  eq(afterSaves, [["c", false]], "autosave: afterSave receives payload and unchanged quality flag");
  eq(savedCount, 1, "autosave: onSaved called once");
  eq(autosave.savedJson(), serializeSettingsDraft(edit3), "autosave: baseline updated after save");
  autosave.schedule(edit3);
  eq(timers.pendingCount(), 0, "autosave: re-scheduling the saved draft is a no-op");
  await timers.fireAll();
  eq(saves.length, 1, "autosave: saved draft not saved twice");
}

// notification quality change flag
{
  const timers = fakeTimers();
  const infos = [];
  const autosave = createSettingsAutosave({
    save: () => {},
    afterSave: (_p, info) => {
      infos.push(info.notificationQualityChanged);
    },
    timers,
  });
  autosave.hydrate(base);
  const q1 = { ...base, notificationQuality: "2160p" };
  autosave.schedule(q1);
  await timers.fireAll();
  const q2 = { ...q1, closeToTray: !q1.closeToTray };
  autosave.schedule(q2);
  await timers.fireAll();
  const q3 = { ...q2, notificationQuality: "1080p" };
  autosave.schedule(q3);
  await timers.fireAll();
  eq(infos, [true, false, true], "autosave: notificationQualityChanged only when quality changes");
}

// save error surfaces through onError and leaves the draft dirty for retry
{
  const timers = fakeTimers();
  const errors = [];
  const saves = [];
  let savedCount = 0;
  let fail = true;
  const autosave = createSettingsAutosave({
    save: async (p) => {
      if (fail) throw new Error("disk full");
      saves.push(p);
    },
    onSaved: () => {
      savedCount += 1;
    },
    onError: (err) => {
      errors.push(String(err));
    },
    timers,
  });
  autosave.hydrate(base);
  autosave.schedule(changed);
  await timers.fireAll();
  eq(errors, ["Error: disk full"], "error: onError called instead of swallowing");
  eq(savedCount, 0, "error: onSaved not called on failure");
  eq(autosave.savedJson(), serializeSettingsDraft(base), "error: baseline unchanged after failure");
  eq(timers.pendingCount(), 0, "error: no automatic retry timer");
  fail = false;
  autosave.schedule(changed);
  eq(timers.pendingCount(), 1, "error: dirty draft can be retried");
  await timers.fireAll();
  eq(saves.length, 1, "error: retry saves the draft");
  eq(saves[0].tmdb_api_key, "new-key", "error: retry payload matches the draft");
  eq(savedCount, 1, "error: onSaved called on successful retry");
  eq(errors.length, 1, "error: no extra error after successful retry");
  eq(autosave.savedJson(), serializeSettingsDraft(changed), "error: baseline updated on retry");
}

// afterSave error is also reported and skips onSaved
{
  const timers = fakeTimers();
  const errors = [];
  let savedCount = 0;
  const autosave = createSettingsAutosave({
    save: () => {},
    afterSave: async () => {
      throw new Error("disk full");
    },
    onSaved: () => {
      savedCount += 1;
    },
    onError: (err) => {
      errors.push(String(err));
    },
    timers,
  });
  autosave.hydrate(base);
  autosave.schedule(changed);
  await timers.fireAll();
  eq(errors, ["Error: disk full"], "afterSave error: reported via onError");
  eq(savedCount, 0, "afterSave error: onSaved not called");
  eq(autosave.savedJson(), serializeSettingsDraft(changed), "afterSave error: save baseline still updated");
}

// cancel and dispose
{
  const timers = fakeTimers();
  const saves = [];
  const autosave = createSettingsAutosave({
    save: (p) => {
      saves.push(p);
    },
    timers,
  });
  autosave.hydrate(base);
  autosave.schedule(changed);
  eq(timers.pendingCount(), 1, "cancel: timer scheduled");
  autosave.cancel();
  eq(timers.pendingCount(), 0, "cancel: pending timer cleared");
  await timers.fireAll();
  eq(saves.length, 0, "cancel: cancelled timer does not save");
  autosave.schedule(changed);
  eq(timers.pendingCount(), 1, "cancel: can schedule again");
  autosave.dispose();
  eq(timers.pendingCount(), 0, "dispose: pending timer cleared");
  autosave.schedule({ ...base, tmdbKey: "after-dispose" });
  eq(timers.pendingCount(), 0, "dispose: later schedules ignored");
  await timers.fireAll();
  eq(saves.length, 0, "dispose: nothing saved after dispose");
}

// flush: saves pending draft immediately (e.g. on unmount) and clears timer
{
  const timers = fakeTimers();
  const saves = [];
  let savedCount = 0;
  const autosave = createSettingsAutosave({
    save: async (p) => {
      saves.push(p);
    },
    onSaved: () => {
      savedCount += 1;
    },
    timers,
  });
  autosave.hydrate(base);
  eq(autosave.isPending(), false, "flush: not pending after hydrate");
  await autosave.flush();
  eq(saves.length, 0, "flush: no-op when nothing is pending");

  const toggled = {
    ...base,
    stremioAddons: [{ name: "Torrentio", manifest_url: "https://t/manifest.json", enabled: false }],
  };
  autosave.schedule(toggled);
  eq(autosave.isPending(), true, "flush: pending after schedule");
  eq(timers.pendingCount(), 1, "flush: timer scheduled before flush");
  await autosave.flush();
  eq(autosave.isPending(), false, "flush: no longer pending after flush");
  eq(timers.pendingCount(), 0, "flush: pending timer cleared");
  eq(saves.length, 1, "flush: saves immediately without waiting for timer");
  eq(saves[0].stremio_addons[0].enabled, false, "flush: saves latest stremio_addons");
  eq(savedCount, 1, "flush: onSaved called");
  eq(autosave.savedJson(), serializeSettingsDraft(toggled), "flush: baseline updated");
  await timers.fireAll();
  eq(saves.length, 1, "flush: timer does not double-save");

  autosave.dispose();
  await autosave.flush();
  eq(saves.length, 1, "flush: no-op after dispose");

  // resume: simulates React StrictMode remount after dispose
  autosave.resume();
  const reenabled = {
    ...base,
    stremioAddons: [{ name: "Torrentio", manifest_url: "https://t/manifest.json", enabled: true }],
  };
  autosave.schedule(reenabled);
  eq(autosave.isPending(), true, "resume: schedules again after dispose");
  await timers.fireAll();
  eq(saves.length, 2, "resume: saves after StrictMode remount");
  eq(saves[1].stremio_addons[0].enabled, true, "resume: saves updated stremio_addons");
}

// no onError / onSaved callbacks is tolerated
{
  const timers = fakeTimers();
  const autosave = createSettingsAutosave({
    save: () => {
      throw new Error("disk full");
    },
    timers,
  });
  autosave.hydrate(base);
  autosave.schedule(changed);
  await timers.fireAll();
  eq(autosave.savedJson(), serializeSettingsDraft(base), "optional callbacks: failure leaves baseline untouched");
}

console.log(`check:settings - ${passed} assertions passed`);
