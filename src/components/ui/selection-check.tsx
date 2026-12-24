import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

/** Selected card/row ring shared by every selection surface. */
export const SELECTION_CARD_RING =
  "border-emerald-400/70 ring-1 ring-emerald-400/60";

/** Checkbox box styling shared by selection controls. */
export function selectionCheckClasses(checked: boolean): string {
  return cn(
    "flex shrink-0 items-center justify-center rounded-md border transition-colors",
    checked
      ? "border-emerald-400 bg-emerald-500 text-black"
      : "border-white/40 bg-black/60 text-transparent",
  );
}

/** Visual checkbox used inside rows/cards while selection mode is active. */
export function SelectionCheck({
  checked,
  className,
}: {
  checked: boolean;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(selectionCheckClasses(checked), "h-5 w-5", className)}
    >
      <Check className="h-3 w-3" strokeWidth={2.5} />
    </span>
  );
}
