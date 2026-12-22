import { useRef, useState } from "react";
import { HexColorInput, HexColorPicker } from "react-colorful";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { Popover } from "@/components/ui/popover";

/**
 * Colour picker (no native colour input): trigger swatch + hex, and a
 * popover overlapping the content below with the react-colorful canvas and a
 * hex input row — same layout as the bento ColorPickerControl.
 */

/** Parses `#rgb` / `#rrggbb` (with or without `#`) into RGB 0–255. */
export function parseHexColor(hex: string): [number, number, number] | null {
  const raw = hex.trim().replace(/^#/, "");
  let full = raw;
  if (raw.length === 3 && /^[0-9a-f]+$/i.test(raw)) {
    full = raw
      .split("")
      .map((c) => c + c)
      .join("");
  }
  if (full.length !== 6 || !/^[0-9a-f]+$/i.test(full)) return null;
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ];
}

function toHex(r: number, g: number, b: number): string {
  const part = (n: number) =>
    Math.max(0, Math.min(255, Math.round(n)))
      .toString(16)
      .padStart(2, "0");
  return `#${part(r)}${part(g)}${part(b)}`;
}

/** Normalises to lowercase `#rrggbb`, or returns the fallback. */
function safeHex(hex: string, fallback = "#ffffff"): string {
  const parsed = parseHexColor(hex);
  if (!parsed) return fallback;
  return toHex(parsed[0], parsed[1], parsed[2]);
}

interface ColorPickerProps {
  value: string;
  onChange: (hex: string) => void;
  /** Accessible name, e.g. "Subtitle text colour". */
  label: string;
  className?: string;
}

export function ColorPicker({ value, onChange, label, className }: ColorPickerProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const current = safeHex(value);

  return (
    <div className={cn("min-w-0", className)}>
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={`${label}: ${current}`}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex h-8 w-full cursor-pointer items-center gap-2 rounded-md border border-white/10 bg-white/[0.04] px-2 text-xs text-zinc-200 transition-colors hover:border-white/20 hover:bg-white/[0.07] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30"
      >
        <span
          className="h-5 w-5 shrink-0 rounded-full border border-white/25 shadow-[inset_0_0_0_1px_rgba(0,0,0,0.25)]"
          style={{ backgroundColor: current }}
        />
        <span className="min-w-0 flex-1 truncate text-left font-mono text-[11px] uppercase tabular-nums text-zinc-300">
          {current}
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
        width={288}
        ariaLabel={label}
        /* 16px outer radius − 12px padding = 4px inner radius, and the 12px
           padding leaves room for the 20px pointers at the canvas edges. */
        className="space-y-2.5 rounded-2xl p-3"
      >
        <div className="w-full">
          <HexColorPicker
            className="wf-colorful"
            color={current}
            onChange={(hex) => onChange(safeHex(hex, current))}
          />
        </div>

        {/* Row radius = popover radius − padding = 4px; the swatch sits
            inside 6px of row padding, so it gets no radius of its own (2px). */}
        <div className="flex items-center gap-2 rounded border border-white/10 bg-white/[0.04] p-1.5">
          <span
            className="h-6 w-6 shrink-0 rounded-sm border border-white/15"
            style={{ backgroundColor: current }}
          />
          <HexColorInput
            color={current}
            onChange={(hex) => onChange(safeHex(hex, current))}
            prefixed
            alpha={false}
            placeholder="#ffffff"
            aria-label={`${label} hex value`}
            className="h-6 min-w-0 flex-1 border-0 bg-transparent font-mono text-xs font-semibold uppercase text-zinc-100 outline-none placeholder:text-zinc-500"
          />
        </div>
      </Popover>
    </div>
  );
}
