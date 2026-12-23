import { cn } from "@/lib/utils";

interface SearchCorrectionNoteProps {
  /** Corrected query whose results are currently shown. */
  correctedQuery: string;
  /** What the user originally typed. */
  originalQuery: string;
  onSearchOriginal: () => void;
  className?: string;
}

/**
 * Subtle note shown when results come from an automatic typo correction:
 * `Showing results for "corrected" · Search "original" instead`.
 */
export function SearchCorrectionNote({
  correctedQuery,
  originalQuery,
  onSearchOriginal,
  className,
}: SearchCorrectionNoteProps) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-1.5 text-xs text-[hsl(var(--muted-foreground))]",
        className,
      )}
    >
      <span>
        Showing results for{" "}
        <span className="font-medium text-[hsl(var(--foreground))]">
          "{correctedQuery}"
        </span>
      </span>
      <span aria-hidden="true">·</span>
      <button
        type="button"
        onClick={onSearchOriginal}
        className="cursor-pointer font-medium text-[hsl(var(--foreground))] underline underline-offset-2 hover:opacity-80"
      >
        Search "{originalQuery}" instead
      </button>
    </div>
  );
}
