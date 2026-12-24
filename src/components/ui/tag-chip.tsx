import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import { normalizeTagKey } from "@/lib/tags";

interface TagChipProps {
  tag: string;
  /** Clicking the chip (filters / selects). */
  onClick?: () => void;
  /** Shows a small remove button after the tag. */
  onRemove?: () => void;
  /** Highlighted state, e.g. active filter. */
  active?: boolean;
  title?: string;
  className?: string;
  /** Stop propagation before firing onClick (cards with row click handlers). */
  stopPropagation?: boolean;
  onKeyDown?: React.KeyboardEventHandler<HTMLButtonElement>;
}

const chipBase =
  "inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium leading-none transition-colors";

function toneClass(active?: boolean): string {
  return active
    ? "border-[hsl(var(--foreground))]/25 bg-[hsl(var(--accent))] text-[hsl(var(--foreground))]"
    : "border-[hsl(var(--border))] bg-[hsl(var(--background))] text-[hsl(var(--muted-foreground))]";
}

export function TagChip({
  tag,
  onClick,
  onRemove,
  active,
  title,
  className,
  stopPropagation,
  onKeyDown,
}: TagChipProps) {
  if (onClick) {
    return (
      <button
        type="button"
        title={title}
        onClick={(e) => {
          if (stopPropagation) e.stopPropagation();
          onClick();
        }}
        onKeyDown={onKeyDown}
        className={cn(
          chipBase,
          toneClass(active),
          "hover:border-[hsl(var(--foreground))]/25 hover:text-[hsl(var(--foreground))] cursor-pointer",
          className,
        )}
      >
        {tag}
      </button>
    );
  }

  return (
    <span className={cn(chipBase, toneClass(active), className)}>
      <span>{tag}</span>
      {onRemove && (
        <button
          type="button"
          aria-label={`Remove ${tag}`}
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
          className="-mr-0.5 rounded p-0.5 text-current opacity-60 transition-opacity hover:opacity-100 cursor-pointer"
        >
          <X className="h-2.5 w-2.5" />
        </button>
      )}
    </span>
  );
}

interface TagListProps {
  tags?: string[] | null;
  onTagClick?: (tag: string) => void;
  onTagRemove?: (tag: string) => void;
  /** Active filter tags (case-insensitive) for highlighting. */
  selected?: string[];
  titleFor?: (tag: string, active: boolean) => string;
  className?: string;
  stopPropagation?: boolean;
  onTagKeyDown?: React.KeyboardEventHandler<HTMLButtonElement>;
}

export function TagList({
  tags,
  onTagClick,
  onTagRemove,
  selected,
  titleFor,
  className,
  stopPropagation,
  onTagKeyDown,
}: TagListProps) {
  if (!tags || tags.length === 0) return null;
  const selectedKeys = new Set((selected ?? []).map(normalizeTagKey));
  return (
    <div className={cn("flex flex-wrap gap-1", className)}>
      {tags.map((tag) => {
        const active = selectedKeys.has(normalizeTagKey(tag));
        const title = titleFor?.(tag, active);
        return (
          <TagChip
            key={tag}
            tag={tag}
            active={onTagClick ? active : undefined}
            title={title}
            onClick={onTagClick ? () => onTagClick(tag) : undefined}
            onRemove={onTagRemove ? () => onTagRemove(tag) : undefined}
            stopPropagation={stopPropagation}
            onKeyDown={onTagKeyDown}
          />
        );
      })}
    </div>
  );
}
