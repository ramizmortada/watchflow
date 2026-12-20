import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { Check, ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

const selectTriggerVariants = cva(
  "flex w-full items-center justify-between gap-2 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] font-medium text-[hsl(var(--foreground))] transition-colors duration-150 hover:bg-[hsl(var(--accent))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] disabled:pointer-events-none disabled:opacity-50 cursor-pointer",
  {
    variants: {
      size: {
        sm: "h-8 px-2.5 text-xs",
        default: "h-9 px-3 text-sm",
        lg: "h-10 px-3.5 text-sm",
      },
    },
    defaultVariants: {
      size: "default",
    },
  },
);

interface OptionItem {
  value: string;
  label: string;
}

interface SelectProps extends VariantProps<typeof selectTriggerVariants> {
  value?: string;
  onChange?: (e: { target: { value: string } }) => void;
  direction?: "down" | "up";
  align?: "left" | "right";
  disabled?: boolean;
  icons?: Record<string, React.ReactNode>;
  iconOnly?: boolean;
  className?: string;
  menuClassName?: string;
  children: React.ReactNode;
}

function extractText(node: React.ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractText).join("");
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return extractText(node.props.children);
  }
  return "";
}

function collectOptions(children: React.ReactNode): OptionItem[] {
  const out: OptionItem[] = [];
  React.Children.forEach(children, (child) => {
    if (!child) return;
    if (Array.isArray(child)) {
      out.push(...collectOptions(child));
      return;
    }
    if (React.isValidElement<{ value?: string; children?: React.ReactNode }>(child)) {
      if (child.type === "option") {
        const text = extractText(child.props.children);
        const val = String(child.props.value ?? text ?? "");
        const label = text || val;
        out.push({ value: val, label });
      } else if (child.props.children) {
        out.push(...collectOptions(child.props.children));
      }
    }
  });
  return out;
}

export function Select({
  value,
  onChange,
  size,
  direction = "down",
  align = "left",
  disabled = false,
  icons,
  iconOnly = false,
  className,
  menuClassName,
  children,
}: SelectProps) {
  const [open, setOpen] = React.useState(false);
  const containerRef = React.useRef<HTMLDivElement>(null);
  const options = React.useMemo(() => collectOptions(children), [children]);
  const selected = options.find((o) => o.value === value) ?? options[0];

  React.useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={containerRef} className={cn("relative inline-block", className)}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          if (!disabled) setOpen((v) => !v);
        }}
        className={cn(selectTriggerVariants({ size }), iconOnly && "px-2 gap-1")}
      >
        <span className="flex items-center gap-1.5 truncate">
          {selected && icons?.[selected.value] && (
            <span className="shrink-0">{icons[selected.value]}</span>
          )}
          {!iconOnly && (
            <span className="truncate">{selected?.label ?? "Select"}</span>
          )}
        </span>
        <ChevronDown
          className={cn(
            "h-3.5 w-3.5 shrink-0 text-[hsl(var(--muted-foreground))] transition-transform duration-150",
            open && "rotate-180",
          )}
        />
      </button>

      {open && (
        <div
          className={cn(
            "absolute z-50 min-w-full w-max max-w-64 max-h-72 overflow-y-auto rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-1 shadow-[0_8px_24px_rgba(0,0,0,0.45)]",
            align === "right" ? "right-0" : "left-0",
            direction === "up" ? "bottom-full mb-1.5" : "top-full mt-1.5",
            menuClassName,
          )}
        >
          {options
            .filter((opt) => opt.value !== "placeholder")
            .map((opt) => {
            const isSelected = opt.value === selected?.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => {
                  onChange?.({ target: { value: opt.value } });
                  setOpen(false);
                }}
                className={cn(
                  "flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors cursor-pointer",
                  isSelected
                    ? "bg-[hsl(var(--accent))] font-semibold text-[hsl(var(--foreground))]"
                    : "text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--accent))]/70 hover:text-[hsl(var(--foreground))]",
                )}
              >
                <span className="flex items-center gap-2 truncate">
                  {icons?.[opt.value] && (
                    <span className="shrink-0">{icons[opt.value]}</span>
                  )}
                  <span className="truncate">{opt.label}</span>
                </span>
                {isSelected && <Check className="h-3.5 w-3.5 shrink-0" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
