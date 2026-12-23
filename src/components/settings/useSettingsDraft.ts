import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AppSettings } from "@/types";
import { SUBTITLE_STYLE_DEFAULTS, type SubtitleStyle } from "@/lib/subtitles/style";
import {
  createSettingsAutosave,
  defaultSettingsDraft,
  hydrateSettingsDraft,
  settingsPayloadFromDraft,
  type SettingsAutosave,
  type SettingsDraft,
  type SettingsDraftUpdate,
} from "./settingsDraft";

/** Minimal save surface the draft needs; lets a caller inject a fake. */
export interface SettingsDraftApi {
  saveSettings(settings: AppSettings): Promise<void>;
}

export interface UseSettingsDraftOptions {
  /** Loaded `get_settings` record; `undefined` until the query resolves. */
  settings: AppSettings | undefined;
  api: SettingsDraftApi;
  afterSave?: (
    payload: AppSettings,
    info: { notificationQualityChanged: boolean },
  ) => void | Promise<void>;
  onSaved?: () => void;
  onError?: (error: unknown) => void;
}

export interface SettingsDraftController {
  draft: SettingsDraft;
  /** Current `save_settings` payload (also used by the Torznab test button). */
  payload: AppSettings;
  update: (update: SettingsDraftUpdate) => void;
  updateStyle: (patch: Partial<SubtitleStyle>) => void;
  resetSubtitleStyle: () => void;
}

/**
 * Owns the Settings form draft: hydrates it from the server record, merges
 * edits and runs the debounced autosave through the pure draft module.
 */
export function useSettingsDraft(options: UseSettingsDraftOptions): SettingsDraftController {
  const [draft, setDraft] = useState<SettingsDraft>(defaultSettingsDraft);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const autosaveRef = useRef<SettingsAutosave | null>(null);
  if (autosaveRef.current === null) {
    autosaveRef.current = createSettingsAutosave({
      save: (payload) => optionsRef.current.api.saveSettings(payload),
      afterSave: (payload, info) => optionsRef.current.afterSave?.(payload, info),
      onSaved: () => optionsRef.current.onSaved?.(),
      onError: (error) => optionsRef.current.onError?.(error),
    });
  }

  useEffect(() => {
    const autosave = autosaveRef.current;
    return () => autosave?.dispose();
  }, []);

  const settings = options.settings;
  useEffect(() => {
    if (!settings) return;
    const next = hydrateSettingsDraft(settings);
    setDraft(next);
    autosaveRef.current?.hydrate(next);
  }, [settings]);

  useEffect(() => {
    const autosave = autosaveRef.current;
    autosave?.schedule(draft);
    return () => autosave?.cancel();
  }, [draft]);

  const update = useCallback((next: SettingsDraftUpdate) => {
    setDraft((prev) => ({
      ...prev,
      ...(typeof next === "function" ? next(prev) : next),
    }));
  }, []);

  const updateStyle = useCallback(
    (patch: Partial<SubtitleStyle>) => {
      setDraft((prev) => ({ ...prev, subtitleStyle: { ...prev.subtitleStyle, ...patch } }));
    },
    [],
  );

  const resetSubtitleStyle = useCallback(() => {
    setDraft((prev) => ({ ...prev, subtitleStyle: { ...SUBTITLE_STYLE_DEFAULTS } }));
  }, []);

  const payload = useMemo(() => settingsPayloadFromDraft(draft), [draft]);

  return { draft, payload, update, updateStyle, resetSubtitleStyle };
}
