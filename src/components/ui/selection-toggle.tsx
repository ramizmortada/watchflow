import { CheckSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { SELECTION_SURFACE_ATTRS } from "@/lib/selectionDismiss";
import { cn } from "@/lib/utils";

interface SelectionToggleButtonProps {
  selectionMode: boolean;
  onToggle: () => void;
  /** Tooltip / accessible label when not selecting, e.g. "Select entries". */
  label: string;
  disabled?: boolean;
  side?: "top" | "bottom";
  className?: string;
}

/**
 * Toolbar toggle used by every page with selection mode. One icon-only
 * control, same tooltip wording ("Done selecting" while active) and style.
 */
export function SelectionToggleButton({
  selectionMode,
  onToggle,
  label,
  disabled = false,
  side = "bottom",
  className,
}: SelectionToggleButtonProps) {
  const text = selectionMode ? "Done selecting" : label;
  return (
    <Tooltip content={text} side={side}>
      <Button
        {...SELECTION_SURFACE_ATTRS}
        type="button"
        variant={selectionMode ? "secondary" : "outline"}
        size="sm"
        aria-label={text}
        aria-pressed={selectionMode}
        disabled={disabled}
        className={cn("h-8 w-8 p-0", className)}
        onClick={(e) => {
          e.stopPropagation();
          onToggle();
        }}
      >
        <CheckSquare className="h-3.5 w-3.5" />
      </Button>
    </Tooltip>
  );
}
