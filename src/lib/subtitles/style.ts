import type { AppSettings } from "@/types";

/**
 * Built-in player subtitle style (C5), shared between the Settings page and
 * the player's subtitle panel. Values mirror `AppSettings.subtitle_*` and are
 * sanitised the same way as the Rust side (`sanitize_subtitle_style`).
 */
export type SubtitleAssOverride = "no" | "scale" | "force" | "strip";

export interface SubtitleStyle {
  /** Font family name; `""` = mpv's default (`sans-serif`). */
  font: string;
  /** mpv `sub-font-size` (12–120). */
  fontSize: number;
  /** `#rrggbb`. */
  color: string;
  /** mpv `sub-border-size` / outline width (0–12). */
  outlineSize: number;
  outlineColor: string;
  backgroundColor: string;
  /** Background box opacity, 0–100 %. */
  backgroundOpacity: number;
  /** mpv `sub-pos`: 0 = top, 100 = bottom. */
  position: number;
  /** mpv `sub-bold` (weight: regular or bold). */
  bold: boolean;
  /** mpv `sub-italic`. */
  italic: boolean;
  assOverride: SubtitleAssOverride;
}

export const SUBTITLE_STYLE_DEFAULTS: SubtitleStyle = {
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
};

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Number.isFinite(value) ? value : min));
}

function hexOr(value: string | undefined, fallback: string): string {
  const raw = (value ?? "").trim().replace(/^#/, "");
  if (raw.length === 3 && /^[0-9a-f]+$/i.test(raw)) {
    return `#${raw[0]}${raw[0]}${raw[1]}${raw[1]}${raw[2]}${raw[2]}`.toLowerCase();
  }
  if (raw.length === 6 && /^[0-9a-f]+$/i.test(raw)) return `#${raw}`.toLowerCase();
  return fallback;
}

function normalizeAssOverride(value: string | undefined): SubtitleAssOverride {
  return value === "no" || value === "scale" || value === "strip" ? value : "force";
}

export function subtitleStyleFromSettings(settings: AppSettings): SubtitleStyle {
  return {
    font: (settings.subtitle_font ?? "").trim(),
    fontSize: Math.round(clamp(settings.subtitle_font_size ?? 38, 12, 120)),
    color: hexOr(settings.subtitle_color, "#ffffff"),
    outlineSize: clamp(settings.subtitle_outline_size ?? 1.65, 0, 12),
    outlineColor: hexOr(settings.subtitle_outline_color, "#000000"),
    backgroundColor: hexOr(settings.subtitle_background_color, "#000000"),
    backgroundOpacity: Math.round(clamp(settings.subtitle_background_opacity ?? 69, 0, 100)),
    position: Math.round(clamp(settings.subtitle_position ?? 100, 0, 100)),
    bold: Boolean(settings.subtitle_bold),
    italic: Boolean(settings.subtitle_italic),
    assOverride: normalizeAssOverride(settings.subtitle_ass_override),
  };
}

/** Returns a copy of `settings` with the style fields replaced. */
export function applySubtitleStyleToSettings(
  settings: AppSettings,
  style: SubtitleStyle,
): AppSettings {
  return {
    ...settings,
    subtitle_font: style.font.trim(),
    subtitle_font_size: Math.round(clamp(style.fontSize, 12, 120)),
    subtitle_color: hexOr(style.color, "#ffffff"),
    subtitle_outline_size: clamp(style.outlineSize, 0, 12),
    subtitle_outline_color: hexOr(style.outlineColor, "#000000"),
    subtitle_background_color: hexOr(style.backgroundColor, "#000000"),
    subtitle_background_opacity: Math.round(clamp(style.backgroundOpacity, 0, 100)),
    subtitle_position: Math.round(clamp(style.position, 0, 100)),
    subtitle_bold: style.bold,
    subtitle_italic: style.italic,
    subtitle_ass_override: style.assOverride,
  };
}

/**
 * mpv commands applying the style (mirrors `player::subtitle_style_commands`).
 * Used for instant live updates from the player's subtitle panel; the same
 * values are also persisted through `save_settings`.
 */
export function subtitleStyleCommands(style: SubtitleStyle): unknown[][] {
  const hex = (color: string) => hexOr(color, "#000000").slice(1).toUpperCase();
  const alpha = Math.round((clamp(style.backgroundOpacity, 0, 100) / 100) * 255);
  const background = `#${alpha.toString(16).padStart(2, "0").toUpperCase()}${hex(style.backgroundColor)}`;
  return [
    ["set_property", "sub-font", style.font.trim() || "sans-serif"],
    ["set_property", "sub-font-size", Math.round(clamp(style.fontSize, 12, 120))],
    ["set_property", "sub-color", `#FF${hex(style.color)}`],
    ["set_property", "sub-border-size", clamp(style.outlineSize, 0, 12)],
    ["set_property", "sub-border-color", `#FF${hex(style.outlineColor)}`],
    ["set_property", "sub-back-color", background],
    // Without a background box mpv's default outline-and-shadow border style
    // only colours the shadow, so background opacity never applies.
    ["set_property", "sub-border-style", "background-box"],
    ["set_property", "sub-pos", Math.round(clamp(style.position, 0, 100))],
    ["set_property", "sub-bold", style.bold],
    ["set_property", "sub-italic", style.italic],
    ["set_property", "sub-ass-override", normalizeAssOverride(style.assOverride)],
  ];
}

/** A subtitle language the user configured, with a preview sentence in it. */
export interface SubtitlePreviewLanguage {
  code: string;
  /** Name of the language, written in that language where possible. */
  label: string;
  /** Sample subtitle line in that language. */
  sample: string;
  rtl: boolean;
}

const PREVIEW_SAMPLES: Record<
  string,
  { label: string; sample: string; rtl?: boolean }
> = {
  en: { label: "English", sample: "This is how your subtitles will look while watching." },
  ar: { label: "العربية", sample: "هكذا ستظهر الترجمة على الشاشة أثناء المشاهدة.", rtl: true },
  fr: { label: "Français", sample: "Voici à quoi ressembleront vos sous-titres pendant la lecture." },
  es: { label: "Español", sample: "Así se verán tus subtítulos mientras ves el video." },
  de: { label: "Deutsch", sample: "So sehen deine Untertitel beim Ansehen aus." },
  it: { label: "Italiano", sample: "Ecco come appariranno i tuoi sottotitoli durante la visione." },
  pt: { label: "Português", sample: "É assim que as suas legendas vão aparecer durante o vídeo." },
  ru: { label: "Русский", sample: "Так будут выглядеть ваши субтитры во время просмотра." },
  tr: { label: "Türkçe", sample: "Altyazılarınız izlerken böyle görünecek." },
  zh: { label: "中文", sample: "观看时，你的字幕将会这样显示。" },
  ja: { label: "日本語", sample: "再生中、字幕はこのように表示されます。" },
  ko: { label: "한국어", sample: "재생 중 자막이 이렇게 표시됩니다." },
  hi: { label: "हिन्दी", sample: "वीडियो चलाते समय आपके सबटाइटल ऐसे दिखेंगे।" },
  ur: { label: "اردو", sample: "دیکھتے وقت آپ کے سب ٹائٹل ایسے نظر آئیں گے۔", rtl: true },
  fa: { label: "فارسی", sample: "زیرنویس‌ها هنگام پخش این‌گونه نمایش داده می‌شوند.", rtl: true },
  he: { label: "עברית", sample: "כך ייראו הכתוביות שלך בזמן הצפייה.", rtl: true },
  nl: { label: "Nederlands", sample: "Zo zien je ondertitels eruit tijdens het kijken." },
  pl: { label: "Polski", sample: "Tak będą wyglądać napisy podczas oglądania." },
  sv: { label: "Svenska", sample: "Så här kommer dina undertexter att se ut när du tittar." },
  no: { label: "Norsk", sample: "Slik vil undertekstene dine se ut mens du ser på." },
  da: { label: "Dansk", sample: "Sådan vil dine undertekster se ud, mens du ser med." },
  fi: { label: "Suomi", sample: "Tältä tekstityksesi näyttävät katselun aikana." },
  cs: { label: "Čeština", sample: "Takto budou vypadat vaše titulky při sledování." },
  sk: { label: "Slovenčina", sample: "Takto budú vyzerať vaše titulky počas sledovania." },
  ro: { label: "Română", sample: "Așa vor arăta subtitrările tale în timpul vizionării." },
  hu: { label: "Magyar", sample: "Így fognak kinézni a felirataid nézés közben." },
  el: { label: "Ελληνικά", sample: "Έτσι θα φαίνονται οι υπότιτλοί σου κατά την αναπαραγωγή." },
  uk: { label: "Українська", sample: "Так виглядатимуть ваші субтитри під час перегляду." },
  vi: { label: "Tiếng Việt", sample: "Đây là cách phụ đề của bạn sẽ hiển thị khi xem." },
  th: { label: "ไทย", sample: "นี่คือลักษณะคำบรรยายของคุณขณะรับชม" },
  id: { label: "Bahasa Indonesia", sample: "Beginilah tampilan subtitle Anda saat menonton." },
  ms: { label: "Bahasa Melayu", sample: "Beginilah rupa sari kata anda semasa menonton." },
  bn: { label: "বাংলা", sample: "দেখার সময় আপনার সাবটাইটেল এভাবে দেখাবে।" },
  ta: { label: "தமிழ்", sample: "பார்க்கும்போது உங்கள் வசன வரிகள் இப்படி தோன்றும்." },
  tl: { label: "Filipino", sample: "Ganito ang magiging hitsura ng iyong mga subtitle habang nanonood." },
  hr: { label: "Hrvatski", sample: "Ovako će izgledati tvoji titlovi tijekom gledanja." },
  sr: { label: "Српски", sample: "Овако ће изгледати ваши титлови током гледања." },
  bg: { label: "Български", sample: "Ето как ще изглеждат субтитрите ви по време на гледане." },
  ca: { label: "Català", sample: "Així es veuran els teus subtítols mentre mires." },
  sw: { label: "Kiswahili", sample: "Hivi ndivyo manukuu yako yatakavyoonekana unapotazama." },
  ku: { label: "Kurdî", sample: "Dema temaşekirinê binivîsên te wisa xuya dikin." },
  az: { label: "Azərbaycanca", sample: "İzləyərkən altyazılarınız belə görünəcək." },
  hy: { label: "Հայերեն", sample: "Ահա թե ինչպես կտեսնվեն ձեր ենթագրերը դիտելիս։" },
  sq: { label: "Shqip", sample: "Kështu do të duken titrat e tua gjatë shikimit." },
  ne: { label: "नेपाली", sample: "हेर्दा तपाईंका उपशीर्षकहरू यस्तो देखिनेछन्।" },
  si: { label: "සිංහල", sample: "නැරඹීමේදී ඔබේ උපසිරැසි මෙසේ දිස්වනු ඇත." },
  km: { label: "ខ្មែរ", sample: "ពេលមើល អក្សររត់របស់អ្នកនឹងបង្ហាញដូចនេះ។" },
  lo: { label: "ລາວ", sample: "ເມື່ອເບິ່ງ ຄຳບັນຍາຍຂອງທ່ານຈະສະແດງແບບນີ້." },
};

/** Lowercased language name / code / ISO 639-2 code → sample key. */
const LANGUAGE_ALIASES: Record<string, string> = {
  ar: "ar", ara: "ar", arabic: "ar",
  en: "en", eng: "en", english: "en",
  fr: "fr", fre: "fr", fra: "fr", french: "fr", français: "fr", francais: "fr",
  es: "es", spa: "es", spanish: "es", español: "es", espanol: "es",
  de: "de", ger: "de", deu: "de", german: "de", deutsch: "de",
  it: "it", ita: "it", italian: "it", italiano: "it",
  pt: "pt", por: "pt", portuguese: "pt", "portuguese (brazil)": "pt", "portuguese (portugal)": "pt", português: "pt", portugues: "pt",
  ru: "ru", rus: "ru", russian: "ru", русский: "ru",
  tr: "tr", tur: "tr", turkish: "tr", türkçe: "tr", turkce: "tr",
  zh: "zh", chi: "zh", zho: "zh", chinese: "zh", "chinese (simplified)": "zh", "chinese (traditional)": "zh", "chinese simplified": "zh", "chinese traditional": "zh", 中文: "zh",
  ja: "ja", jpn: "ja", japanese: "ja", 日本語: "ja",
  ko: "ko", kor: "ko", korean: "ko", 한국어: "ko",
  hi: "hi", hin: "hi", hindi: "hi", हिन्दी: "hi",
  ur: "ur", urd: "ur", urdu: "ur",
  fa: "fa", per: "fa", fas: "fa", persian: "fa", farsi: "fa",
  he: "he", heb: "he", hebrew: "he", iw: "he",
  nl: "nl", dut: "nl", nld: "nl", dutch: "nl", nederlands: "nl",
  pl: "pl", pol: "pl", polish: "pl", polski: "pl",
  sv: "sv", swe: "sv", swedish: "sv", svenska: "sv",
  no: "no", nor: "no", norwegian: "no", nb: "no", nn: "no", norsk: "no",
  da: "da", dan: "da", danish: "da", dansk: "da",
  fi: "fi", fin: "fi", finnish: "fi", suomi: "fi",
  cs: "cs", cze: "cs", ces: "cs", czech: "cs", čeština: "cs",
  sk: "sk", slo: "sk", slk: "sk", slovak: "sk", slovenčina: "sk",
  ro: "ro", rum: "ro", ron: "ro", romanian: "ro", română: "ro",
  hu: "hu", hun: "hu", hungarian: "hu", magyar: "hu",
  el: "el", gre: "el", ell: "el", greek: "el", ελληνικά: "el",
  uk: "uk", ukr: "uk", ukrainian: "uk", українська: "uk",
  vi: "vi", vie: "vi", vietnamese: "vi", "tiếng việt": "vi",
  th: "th", tha: "th", thai: "th", ไทย: "th",
  id: "id", ind: "id", indonesian: "id", "bahasa indonesia": "id",
  ms: "ms", may: "ms", msa: "ms", malay: "ms", "bahasa melayu": "ms",
  bn: "bn", ben: "bn", bengali: "bn", bangla: "bn",
  ta: "ta", tam: "ta", tamil: "ta",
  tl: "tl", tgl: "tl", tagalog: "tl", filipino: "tl", fil: "tl",
  hr: "hr", hrv: "hr", croatian: "hr", hrvatski: "hr",
  sr: "sr", srp: "sr", serbian: "sr", српски: "sr",
  bg: "bg", bul: "bg", bulgarian: "bg", български: "bg",
  ca: "ca", cat: "ca", catalan: "ca", català: "ca",
  sw: "sw", swa: "sw", swahili: "sw", kiswahili: "sw",
  ku: "ku", kur: "ku", kurdish: "ku", kurdî: "ku",
  az: "az", aze: "az", azerbaijani: "az", azərbaycanca: "az",
  hy: "hy", arm: "hy", hye: "hy", armenian: "hy", հայերեն: "hy",
  sq: "sq", alb: "sq", sqi: "sq", albanian: "sq", shqip: "sq",
  ne: "ne", nep: "ne", nepali: "ne",
  si: "si", sin: "si", sinhala: "si",
  km: "km", khm: "km", khmer: "km",
  lo: "lo", lao: "lo",
};

/** Sample text for one configured subtitle language name or code. */
export function previewLanguageFor(token: string): SubtitlePreviewLanguage {
  const trimmed = token.trim();
  const key = LANGUAGE_ALIASES[trimmed.toLowerCase()] ?? (PREVIEW_SAMPLES[trimmed.toLowerCase()] ? trimmed.toLowerCase() : undefined);
  if (key && PREVIEW_SAMPLES[key]) {
    const entry = PREVIEW_SAMPLES[key];
    return { code: key, label: entry.label, sample: entry.sample, rtl: Boolean(entry.rtl) };
  }
  // Unknown language: keep it selectable, preview with the English sample.
  return {
    code: trimmed.toLowerCase(),
    label: trimmed || "English",
    sample: PREVIEW_SAMPLES.en.sample,
    rtl: false,
  };
}

/**
 * Preview languages derived from the user's "Primary,Secondary" subtitle
 * language setting (e.g. "Arabic,English" → العربية, English). Falls back to
 * English when the setting is empty.
 */
export function previewLanguagesForSetting(setting: string | undefined): SubtitlePreviewLanguage[] {
  const tokens = (setting ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  const list: SubtitlePreviewLanguage[] = [];
  const seen = new Set<string>();
  for (const token of tokens.length > 0 ? tokens : ["English"]) {
    const lang = previewLanguageFor(token);
    const dedupeKey = lang.label.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    list.push(lang);
  }
  return list;
}
