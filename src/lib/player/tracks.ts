import type { MpvTrack } from "./api";

/** A subtitle track as shown in the player's subtitle menu. */
export interface SubtitleTrack {
  /** mpv track id (`sid` value when selected). */
  id: number;
  /** Primary label: file name for external tracks, title/language for embedded. */
  name: string;
  /** Language name ("English") when known, otherwise null. */
  language: string | null;
  /** Uppercase format label ("ASS", "SRT", "PGS", …) or null when unknown. */
  format: string | null;
  /** True for subtitle files added with `sub-add`. */
  external: boolean;
  /** Base name of the subtitle file for external tracks. */
  fileName: string | null;
  /** Secondary line: language (when not already the name), format, Embedded / External file. */
  detail: string;
}

/** A subtitle choice for mpv's `sid` property: a track id, or "no" for off. */
export type SubtitleChoice = number | "no";

const LANGUAGE_NAMES: Record<string, string> = {
  en: "English",
  eng: "English",
  english: "English",
  ar: "Arabic",
  ara: "Arabic",
  arabic: "Arabic",
  bg: "Bulgarian",
  bul: "Bulgarian",
  bulgarian: "Bulgarian",
  bn: "Bengali",
  ben: "Bengali",
  bengali: "Bengali",
  ca: "Catalan",
  cat: "Catalan",
  catalan: "Catalan",
  cs: "Czech",
  cze: "Czech",
  ces: "Czech",
  czech: "Czech",
  da: "Danish",
  dan: "Danish",
  danish: "Danish",
  de: "German",
  ger: "German",
  deu: "German",
  german: "German",
  el: "Greek",
  gre: "Greek",
  ell: "Greek",
  greek: "Greek",
  es: "Spanish",
  spa: "Spanish",
  spanish: "Spanish",
  et: "Estonian",
  est: "Estonian",
  estonian: "Estonian",
  fa: "Persian",
  per: "Persian",
  fas: "Persian",
  persian: "Persian",
  farsi: "Persian",
  fi: "Finnish",
  fin: "Finnish",
  finnish: "Finnish",
  fr: "French",
  fre: "French",
  fra: "French",
  french: "French",
  he: "Hebrew",
  heb: "Hebrew",
  hebrew: "Hebrew",
  hi: "Hindi",
  hin: "Hindi",
  hindi: "Hindi",
  hr: "Croatian",
  hrv: "Croatian",
  croatian: "Croatian",
  hu: "Hungarian",
  hun: "Hungarian",
  hungarian: "Hungarian",
  id: "Indonesian",
  ind: "Indonesian",
  indonesian: "Indonesian",
  is: "Icelandic",
  ice: "Icelandic",
  isl: "Icelandic",
  icelandic: "Icelandic",
  it: "Italian",
  ita: "Italian",
  italian: "Italian",
  ja: "Japanese",
  jpn: "Japanese",
  japanese: "Japanese",
  ko: "Korean",
  kor: "Korean",
  korean: "Korean",
  lt: "Lithuanian",
  lit: "Lithuanian",
  lithuanian: "Lithuanian",
  lv: "Latvian",
  lav: "Latvian",
  latvian: "Latvian",
  ms: "Malay",
  may: "Malay",
  msa: "Malay",
  malay: "Malay",
  nl: "Dutch",
  dut: "Dutch",
  nld: "Dutch",
  dutch: "Dutch",
  no: "Norwegian",
  nor: "Norwegian",
  norwegian: "Norwegian",
  nb: "Norwegian",
  nob: "Norwegian",
  pl: "Polish",
  pol: "Polish",
  polish: "Polish",
  pt: "Portuguese",
  por: "Portuguese",
  portuguese: "Portuguese",
  ro: "Romanian",
  rum: "Romanian",
  ron: "Romanian",
  romanian: "Romanian",
  ru: "Russian",
  rus: "Russian",
  russian: "Russian",
  sk: "Slovak",
  slo: "Slovak",
  slk: "Slovak",
  slovak: "Slovak",
  sl: "Slovenian",
  slv: "Slovenian",
  slovenian: "Slovenian",
  sq: "Albanian",
  alb: "Albanian",
  sqi: "Albanian",
  albanian: "Albanian",
  sr: "Serbian",
  srp: "Serbian",
  serbian: "Serbian",
  sv: "Swedish",
  swe: "Swedish",
  swedish: "Swedish",
  sw: "Swahili",
  swa: "Swahili",
  swahili: "Swahili",
  ta: "Tamil",
  tam: "Tamil",
  tamil: "Tamil",
  te: "Telugu",
  tel: "Telugu",
  telugu: "Telugu",
  th: "Thai",
  tha: "Thai",
  thai: "Thai",
  tr: "Turkish",
  tur: "Turkish",
  turkish: "Turkish",
  uk: "Ukrainian",
  ukr: "Ukrainian",
  ukrainian: "Ukrainian",
  ur: "Urdu",
  urd: "Urdu",
  urdu: "Urdu",
  vi: "Vietnamese",
  vie: "Vietnamese",
  vietnamese: "Vietnamese",
  zh: "Chinese",
  chi: "Chinese",
  zho: "Chinese",
  chinese: "Chinese",
  cmn: "Chinese",
  yue: "Cantonese",
};

const CODEC_FORMATS: Record<string, string> = {
  subrip: "SRT",
  srt: "SRT",
  ass: "ASS",
  ssa: "SSA",
  webvtt: "WebVTT",
  vtt: "WebVTT",
  hdmv_pgs_subtitle: "PGS",
  pgs: "PGS",
  sup: "PGS",
  dvd_subtitle: "VobSub",
  vobsub: "VobSub",
  dvb_subtitle: "DVB",
  dvb_teletext: "Teletext",
  teletext: "Teletext",
  mov_text: "TX3G",
  tx3g: "TX3G",
  microdvd: "MicroDVD",
  subviewer: "SubViewer",
  subviewer1: "SubViewer",
  sami: "SAMI",
  eia_608: "CEA-608",
  arib_caption: "ARIB",
};

function baseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

/** Display name for a language code / language name, or null when unknown. */
export function languageName(raw: string | null | undefined): string | null {
  const key = raw?.trim().toLowerCase();
  if (!key) return null;
  return LANGUAGE_NAMES[key] ?? null;
}

/** Format label for an mpv codec or a file extension, or null when unknown. */
function formatLabel(raw: string | null | undefined): string | null {
  const key = raw?.trim().toLowerCase();
  if (!key) return null;
  const known = CODEC_FORMATS[key];
  if (known) return known;
  // Unknown codec names still read better than nothing ("dvd_nav" → "DVD NAV").
  return key.replace(/_subtitle$/, "").replace(/_/g, " ").toUpperCase();
}

function extensionOf(fileName: string): string | null {
  const dot = fileName.lastIndexOf(".");
  if (dot <= 0 || dot === fileName.length - 1) return null;
  return fileName.slice(dot + 1);
}

/**
 * Guesses the language from a subtitle file name: `Show.S01E01.en.srt`,
 * `Film.english.srt`, `Film_ar.srt`. Only tokens that name a language count.
 */
export function languageFromFileName(fileName: string): string | null {
  const dot = fileName.lastIndexOf(".");
  const stem = dot > 0 ? fileName.slice(0, dot) : fileName;
  const tokens = stem.split(/[\s._\-()[\]]+/).filter(Boolean);
  for (let i = tokens.length - 1; i >= 0; i--) {
    const found = languageName(tokens[i]);
    if (found) return found;
  }
  return null;
}

/** Subtitle tracks from mpv's track-list, in mpv's order (embedded, then external). */
export function subtitleTracks(trackList: unknown): SubtitleTrack[] {
  if (!Array.isArray(trackList)) return [];
  const tracks: SubtitleTrack[] = [];
  for (const raw of trackList as MpvTrack[]) {
    if (!raw || raw.type !== "sub" || typeof raw.id !== "number") continue;
    const external = raw.external === true;
    const fileName =
      external && typeof raw["external-filename"] === "string" && raw["external-filename"].trim()
        ? baseName(raw["external-filename"].trim())
        : null;
    const title = raw.title?.trim() || null;
    const language = languageName(raw.lang) ?? (fileName ? languageFromFileName(fileName) : null);
    const format =
      formatLabel(raw.codec) ?? (fileName ? formatLabel(extensionOf(fileName)) : null);
    const name = external
      ? (title ?? fileName ?? language ?? `Track ${raw.id}`)
      : (title ?? language ?? `Track ${raw.id}`);
    const detailParts: string[] = [];
    if (language && language !== name) detailParts.push(language);
    if (format) detailParts.push(format);
    detailParts.push(external ? "External file" : "Embedded");
    tracks.push({
      id: raw.id,
      name,
      language,
      format,
      external,
      fileName,
      detail: detailParts.join(" · "),
    });
  }
  return tracks;
}

/**
 * Cycles `[tracks…, off]`: the track after `current`, "no" after the last
 * track, and the first track when subtitles are currently off.
 */
export function nextSubtitleSid(
  tracks: readonly SubtitleTrack[],
  current: number | null,
): SubtitleChoice {
  if (tracks.length === 0) return "no";
  const index = current == null ? -1 : tracks.findIndex((track) => track.id === current);
  if (index < 0) return tracks[0].id;
  if (index >= tracks.length - 1) return "no";
  return tracks[index + 1].id;
}

/** An audio track as shown in the player's audio menu. */
export interface AudioTrack {
  /** mpv track id (`aid` value when selected). */
  id: number;
  /** Primary label: title, language name or "Track N". */
  name: string;
  language: string | null;
  /** Uppercase codec label ("AC3", "DTS", "AAC", …) or null when unknown. */
  codec: string | null;
  /** Channel layout ("5.1", "Stereo", …) or null when unknown. */
  channels: string | null;
  /** Secondary line: language (when not already the name), codec, channels. */
  detail: string;
}

const AUDIO_CODECS: Record<string, string> = {
  ac3: "AC3",
  eac3: "E-AC3",
  "e-ac-3": "E-AC3",
  truehd: "TrueHD",
  dts: "DTS",
  "dts-hd": "DTS-HD",
  aac: "AAC",
  opus: "Opus",
  flac: "FLAC",
  mp3: "MP3",
  mp2: "MP2",
  vorbis: "Vorbis",
  pcm: "PCM",
  alac: "ALAC",
  wmapro: "WMA Pro",
  wmav2: "WMA",
};

function audioCodecLabel(raw: string | null | undefined): string | null {
  const key = raw?.trim().toLowerCase();
  if (!key) return null;
  return AUDIO_CODECS[key] ?? key.toUpperCase();
}

/** Lower-case channel names like "stereo" / "mono" read better capitalised. */
function channelLabel(raw: string | null | undefined): string | null {
  const value = raw?.trim();
  if (!value) return null;
  if (/^(stereo|mono)$/i.test(value)) return value[0].toUpperCase() + value.slice(1).toLowerCase();
  return value;
}

/** Audio tracks from mpv's track-list, in mpv's order. */
export function audioTracks(trackList: unknown): AudioTrack[] {
  if (!Array.isArray(trackList)) return [];
  const tracks: AudioTrack[] = [];
  for (const raw of trackList as MpvTrack[]) {
    if (!raw || raw.type !== "audio" || typeof raw.id !== "number") continue;
    const title = raw.title?.trim() || null;
    const language = languageName(raw.lang);
    const codec = audioCodecLabel(raw.codec);
    const channels = channelLabel(raw["demux-channels"]);
    const name = title ?? language ?? `Track ${raw.id}`;
    const detailParts: string[] = [];
    if (language && language !== name) detailParts.push(language);
    if (codec) detailParts.push(codec);
    if (channels) detailParts.push(channels);
    tracks.push({
      id: raw.id,
      name,
      language,
      codec,
      channels,
      detail: detailParts.join(" · ") || "Audio",
    });
  }
  return tracks;
}

/** Short footer notice for a subtitle choice. */
export function subtitleChoiceLabel(
  tracks: readonly SubtitleTrack[],
  choice: SubtitleChoice,
): string {
  if (choice === "no") return "Subtitles off";
  const track = tracks.find((item) => item.id === choice);
  return track ? `Subtitles: ${track.name}` : "Subtitles on";
}
