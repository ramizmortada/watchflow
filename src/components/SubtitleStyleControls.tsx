import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Check, ChevronDown, Italic, RotateCcw, Search } from "lucide-react";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import {
  SUBTITLE_STYLE_DEFAULTS,
  previewLanguagesForSetting,
  type SubtitleStyle,
} from "@/lib/subtitles/style";
import { ColorPicker } from "@/components/ui/color-picker";
import { Popover } from "@/components/ui/popover";
import { SegmentedTabs, type SegmentedTabItem } from "@/components/ui/segmented-tabs";
import { Select } from "@/components/ui/select";

/**
 * Subtitle style controls (C5) shared by the Settings page and the built-in
 * player's subtitle panel: font picker, weight/italic, size, colours (custom
 * colour picker), outline, background, position, ASS override, plus a live
 * preview drawn in the user's configured subtitle language(s).
 */

let cachedFonts: string[] | null = null;
let fontsPromise: Promise<string[]> | null = null;

function useSystemFonts() {
  const [fonts, setFonts] = useState<string[]>(cachedFonts ?? []);
  const [loading, setLoading] = useState(cachedFonts === null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (cachedFonts) {
      setFonts(cachedFonts);
      setLoading(false);
      return;
    }
    if (!fontsPromise) {
      fontsPromise = api
        .listSystemFonts()
        .then((list) => {
          cachedFonts = list;
          return list;
        })
        .catch((err) => {
          fontsPromise = null;
          throw err;
        });
    }
    let alive = true;
    fontsPromise
      .then((list) => {
        if (!alive) return;
        setFonts(list);
        setLoading(false);
      })
      .catch(() => {
        if (!alive) return;
        setLoading(false);
        setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, []);
  return { fonts, loading, failed };
}

function cssFontFamily(name: string): string | undefined {
  const clean = name.replace(/["\\]/g, "").trim();
  if (!clean) return undefined;
  return `"${clean}", sans-serif`;
}

function hexToRgba(hex: string, opacityPercent: number): string {
  const raw = hex.replace(/^#/, "");
  const r = parseInt(raw.slice(0, 2), 16) || 0;
  const g = parseInt(raw.slice(2, 4), 16) || 0;
  const b = parseInt(raw.slice(4, 6), 16) || 0;
  return `rgba(${r}, ${g}, ${b}, ${(opacityPercent / 100).toFixed(2)})`;
}

interface FontPickerProps {
  value: string;
  fonts: string[];
  fontsLoading: boolean;
  fontsFailed: boolean;
  onChange: (font: string) => void;
}

/** Searchable font picker (Default + installed fonts) in an anchored popover. */
function FontPicker({ value, fonts, fontsLoading, fontsFailed, onChange }: FontPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);

  const trimmedQuery = query.trim();
  const filtered = useMemo(() => {
    const q = trimmedQuery.toLowerCase();
    if (!q) return fonts;
    return fonts.filter((name) => name.toLowerCase().includes(q));
  }, [fonts, trimmedQuery]);
  const exactMatch = filtered.some((name) => name.toLowerCase() === trimmedQuery.toLowerCase());
  const canUseCustom = trimmedQuery.length > 0 && !exactMatch;

  const choose = (name: string) => {
    onChange(name);
    setOpen(false);
  };

  return (
    <div className="min-w-0">
      <button
        ref={triggerRef}
        type="button"
        aria-label="Subtitle font"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex h-8 w-full cursor-pointer items-center gap-2 rounded-md border border-white/10 bg-white/[0.04] px-2.5 text-xs text-zinc-100 transition-colors hover:border-white/20 hover:bg-white/[0.07] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30"
      >
        <span
          className="min-w-0 flex-1 truncate text-left"
          style={{ fontFamily: cssFontFamily(value) }}
        >
          {value || "Default (sans-serif)"}
        </span>
        <ChevronDown
          className={cn(
            "h-3.5 w-3.5 shrink-0 text-zinc-400 transition-transform",
            open && "rotate-180",
          )}
          strokeWidth={1.75}
        />
      </button>

      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={triggerRef}
        width="anchor"
        ariaLabel="Subtitle font"
        className="p-2"
      >
        <div className="space-y-1.5">
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500"
              strokeWidth={1.75}
            />
            <input
              type="text"
              value={query}
              autoFocus
              spellCheck={false}
              placeholder="Search fonts…"
              aria-label="Search subtitle fonts"
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && canUseCustom) {
                  e.preventDefault();
                  choose(trimmedQuery);
                }
              }}
              className="h-8 w-full rounded-md border border-white/10 bg-black/40 pl-7 pr-2 text-xs text-zinc-100 outline-none placeholder:text-zinc-500 focus:border-white/30"
            />
          </div>

          <div
            role="listbox"
            aria-label="Fonts"
            className="max-h-52 overflow-y-auto overscroll-contain rounded-md border border-white/5"
          >
            {!trimmedQuery && (
              <button
                type="button"
                role="option"
                aria-selected={value === ""}
                onClick={() => choose("")}
                className={cn(
                  "flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-white/10",
                  value === "" ? "bg-white/[0.08] text-emerald-300" : "text-zinc-200",
                )}
              >
                <span className="truncate">Default (sans-serif)</span>
                {value === "" && <Check className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />}
              </button>
            )}

            {canUseCustom && (
              <button
                type="button"
                role="option"
                aria-selected={false}
                onClick={() => choose(trimmedQuery)}
                className="flex w-full cursor-pointer items-center justify-between gap-2 border-b border-white/5 px-2.5 py-1.5 text-left text-xs text-zinc-200 transition-colors hover:bg-white/10"
              >
                <span className="truncate">
                  Use “<span className="font-medium">{trimmedQuery}</span>”
                </span>
              </button>
            )}

            {filtered.map((name) => {
              const selected = value.toLowerCase() === name.toLowerCase();
              return (
                <button
                  key={name}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onClick={() => choose(name)}
                  className={cn(
                    "flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-white/10",
                    selected ? "bg-white/[0.08] text-emerald-300" : "text-zinc-200",
                  )}
                >
                  <span className="truncate" style={{ fontFamily: cssFontFamily(name) }}>
                    {name}
                  </span>
                  {selected && <Check className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />}
                </button>
              );
            })}

            {filtered.length === 0 && !canUseCustom && (
              <p className="px-2.5 py-2 text-[11px] text-zinc-500">
                {fontsLoading
                  ? "Loading fonts…"
                  : fontsFailed
                    ? "Could not read installed fonts. Type a font name and press Enter."
                    : fonts.length === 0
                      ? "No installed fonts found. Type a font name and press Enter."
                      : "No matching fonts."}
              </p>
            )}
          </div>
          <p className="px-0.5 text-[10px] text-zinc-500">
            {fontsLoading ? "Loading installed fonts…" : `${fonts.length} installed fonts`}
          </p>
        </div>
      </Popover>
    </div>
  );
}

const WEIGHT_TABS: readonly SegmentedTabItem<"regular" | "bold">[] = [
  { id: "regular", label: "Regular" },
  { id: "bold", label: "Bold" },
];

interface RangeInputProps {
  value: number;
  min: number;
  max: number;
  step: number;
  label: string;
  onChange: (value: number) => void;
}

/** Plain range input with a custom (borderless) track and filled fill. */
function RangeInput({ value, min, max, step, label, onChange }: RangeInputProps) {
  const percent = max > min ? ((value - min) / (max - min)) * 100 : 0;
  return (
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      aria-label={label}
      onChange={(e) => onChange(Number(e.target.value))}
      className="wf-slider w-full"
      style={{ "--wf-fill": `${percent}%` } as CSSProperties}
    />
  );
}

interface SubtitleStyleControlsProps {
  value: SubtitleStyle;
  /** Merge a partial change into the current style. */
  onChange: (patch: Partial<SubtitleStyle>) => void;
  /** Restore every style field to the default. */
  onReset: () => void;
  /** Comma separated subtitle language setting (e.g. "Arabic,English"). */
  languageSetting: string;
  /** Tighter single-column layout for the player's side panel. */
  compact?: boolean;
}

export function SubtitleStyleControls({
  value,
  onChange,
  onReset,
  languageSetting,
  compact = false,
}: SubtitleStyleControlsProps) {
  const { fonts, loading: fontsLoading, failed: fontsFailed } = useSystemFonts();
  const languages = useMemo(
    () => previewLanguagesForSetting(languageSetting),
    [languageSetting],
  );
  const [previewCode, setPreviewCode] = useState<string>(languages[0]?.code ?? "en");

  useEffect(() => {
    if (!languages.some((lang) => lang.code === previewCode)) {
      setPreviewCode(languages[0]?.code ?? "en");
    }
  }, [languages, previewCode]);

  const activeLanguage = languages.find((lang) => lang.code === previewCode) ?? languages[0];
  const isDefault =
    JSON.stringify(value) === JSON.stringify(SUBTITLE_STYLE_DEFAULTS);

  // Preview box (mirrors the style; position moves the sample top/bottom).
  const outline = Math.min(value.outlineSize, 4);
  const textShadow =
    outline > 0
      ? [
          [-outline, -outline],
          [0, -outline],
          [outline, -outline],
          [-outline, 0],
          [outline, 0],
          [-outline, outline],
          [0, outline],
          [outline, outline],
        ]
          .map(([x, y]) => `${x}px ${y}px 0 ${value.outlineColor}`)
          .join(", ")
      : "none";
  const previewFontSize = compact
    ? Math.round(9 + value.fontSize * 0.28)
    : Math.round(10 + value.fontSize * 0.35);
  const previewAlign =
    value.position >= 75 ? "items-end" : value.position <= 25 ? "items-start" : "items-center";

  return (
    <div className="min-w-0 space-y-4">
      {/* Preview language + reset */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-zinc-400">Preview in</span>
          {languages.map((lang) => {
            const active = lang.code === activeLanguage?.code;
            return (
              <button
                key={`${lang.code}-${lang.label}`}
                type="button"
                aria-pressed={active}
                title={lang.label}
                onClick={() => setPreviewCode(lang.code)}
                className={cn(
                  "inline-flex h-6 cursor-pointer items-center rounded-full border px-2.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30",
                  active
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
                    : "border-white/10 bg-white/[0.03] text-zinc-300 hover:border-white/20 hover:text-white",
                )}
              >
                {lang.label}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          onClick={onReset}
          disabled={isDefault}
          title="Restore the default subtitle style"
          className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[11px] font-medium text-zinc-300 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30 disabled:cursor-default disabled:opacity-40"
        >
          <RotateCcw className="h-3 w-3" strokeWidth={1.75} />
          Reset
        </button>
      </div>

      {/* Live preview in the chosen language over a video-like backdrop so the
          background box opacity, outline and colours are all visible. */}
      <div
        className={cn(
          "flex w-full justify-center overflow-hidden rounded-lg border border-white/10 bg-[radial-gradient(120%_100%_at_15%_10%,#55657d_0%,#2a3442_48%,#10141b_100%)] px-3",
          compact ? "h-24 py-2.5" : "h-28 py-3",
        )}
      >
        <div className={cn("flex h-full w-full justify-center", previewAlign)}>
          <span
            dir={activeLanguage?.rtl ? "rtl" : "ltr"}
            lang={activeLanguage?.code}
            className="mx-auto max-w-full rounded-sm px-2 py-0.5 text-center leading-snug whitespace-normal break-words"
            style={{
              color: value.color,
              fontFamily: cssFontFamily(value.font),
              fontWeight: value.bold ? 700 : 400,
              fontStyle: value.italic ? "italic" : "normal",
              fontSize: `${previewFontSize}px`,
              textShadow,
              backgroundColor: hexToRgba(value.backgroundColor, value.backgroundOpacity),
            }}
          >
            {activeLanguage?.sample}
          </span>
        </div>
      </div>

      {/* Font + weight */}
      <div
        className={cn(
          compact
            ? "grid grid-cols-1 gap-3"
            : "grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-2",
        )}
      >
        <div className="min-w-0 space-y-1.5">
          <span className="block text-xs font-medium">Font</span>
          <FontPicker
            value={value.font}
            fonts={fonts}
            fontsLoading={fontsLoading}
            fontsFailed={fontsFailed}
            onChange={(font) => onChange({ font })}
          />
        </div>
        <div className="min-w-0 space-y-1.5">
          <span className="block text-xs font-medium">Weight</span>
          <div className="flex flex-wrap items-center gap-1.5">
            <SegmentedTabs
              ariaLabel="Subtitle font weight"
              items={WEIGHT_TABS}
              value={value.bold ? "bold" : "regular"}
              onChange={(id) => onChange({ bold: id === "bold" })}
            />
            <div className="inline-flex h-9 items-center rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-1">
              <button
                type="button"
                aria-pressed={value.italic}
                aria-label="Italic subtitles"
                title="Italic"
                onClick={() => onChange({ italic: !value.italic })}
                className={cn(
                  "inline-flex h-7 min-w-7 cursor-pointer items-center justify-center rounded-md px-2 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]",
                  value.italic
                    ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))] shadow-sm"
                    : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
                )}
              >
                <Italic className="h-3.5 w-3.5" strokeWidth={2} />
              </button>
            </div>
          </div>
          <p className="text-[11px] text-[#85858b]">
            Regular or bold, as mpv's subtitle renderer supports for plain text.
          </p>
        </div>
      </div>

      {/* Sliders */}
      <div
        className={cn(
          compact
            ? "grid grid-cols-1 gap-3"
            : "grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-2",
        )}
      >
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium">Text size</span>
            <span className="tabular-nums text-zinc-400">{value.fontSize}</span>
          </div>
          <RangeInput
            min={12}
            max={120}
            step={1}
            value={value.fontSize}
            label="Subtitle text size"
            onChange={(fontSize) => onChange({ fontSize })}
          />
        </div>
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium">Vertical position</span>
            <span className="tabular-nums text-zinc-400">
              {value.position === 100
                ? "Bottom"
                : value.position === 0
                  ? "Top"
                  : `${value.position}%`}
            </span>
          </div>
          <RangeInput
            min={0}
            max={100}
            step={5}
            value={value.position}
            label="Subtitle vertical position (0 = top, 100 = bottom)"
            onChange={(position) => onChange({ position })}
          />
          {!compact && (
            <p className="text-[11px] text-[#85858b]">
              0 = top of the video, 100 = bottom (default).
            </p>
          )}
        </div>
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium">Outline thickness</span>
            <span className="tabular-nums text-zinc-400">
              {value.outlineSize.toFixed(2)} {value.outlineSize === 0 ? "(off)" : ""}
            </span>
          </div>
          <RangeInput
            min={0}
            max={8}
            step={0.25}
            value={value.outlineSize}
            label="Subtitle outline thickness"
            onChange={(outlineSize) => onChange({ outlineSize })}
          />
        </div>
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium">Background opacity</span>
            <span className="tabular-nums text-zinc-400">
              {value.backgroundOpacity}% {value.backgroundOpacity === 0 ? "(no box)" : ""}
            </span>
          </div>
          <RangeInput
            min={0}
            max={100}
            step={5}
            value={value.backgroundOpacity}
            label="Subtitle background opacity"
            onChange={(backgroundOpacity) => onChange({ backgroundOpacity })}
          />
        </div>
      </div>

      {/* Colours */}
      <div
        className={cn(
          "grid grid-cols-1 gap-3",
          !compact && "sm:grid-cols-3 sm:gap-x-6",
        )}
      >
        <div className="min-w-0 space-y-1.5">
          <span className="block text-xs font-medium">Text colour</span>
          <ColorPicker
            label="Subtitle text colour"
            value={value.color}
            onChange={(color) => onChange({ color })}
          />
        </div>
        <div className="min-w-0 space-y-1.5">
          <span className="block text-xs font-medium">Outline colour</span>
          <ColorPicker
            label="Subtitle outline colour"
            value={value.outlineColor}
            onChange={(outlineColor) => onChange({ outlineColor })}
          />
        </div>
        <div className="min-w-0 space-y-1.5">
          <span className="block text-xs font-medium">Background colour</span>
          <ColorPicker
            label="Subtitle background colour"
            value={value.backgroundColor}
            onChange={(backgroundColor) => onChange({ backgroundColor })}
          />
        </div>
      </div>

      {/* ASS/SSA override */}
      <div className="space-y-1.5 border-t border-white/10 pt-3">
        <span className="block text-xs font-medium">ASS/SSA override</span>
        <Select
          size="sm"
          value={value.assOverride}
          onChange={(e) =>
            onChange({
              assOverride: e.target.value as SubtitleStyle["assOverride"],
            })
          }
          className={compact ? "w-full" : "w-56"}
        >
          <option value="scale">Scale (default)</option>
          <option value="force">Force</option>
          <option value="strip">Strip</option>
          <option value="no">None</option>
        </Select>
        <p className="text-[11px] text-zinc-500">
          For ASS/SSA tracks: <span className="font-medium text-zinc-300">Scale</span> keeps the
          track's styling and layout (signs stay in place) and scales it to the player;{" "}
          <span className="font-medium text-zinc-300">Force</span> applies the controls above over
          its styling; <span className="font-medium text-zinc-300">Strip</span> ignores the track's
          own styling; <span className="font-medium text-zinc-300">None</span> leaves ASS tracks
          untouched (the controls above are ignored).
        </p>
      </div>
    </div>
  );
}
