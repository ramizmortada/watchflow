import {
  ArrowDown10,
  ArrowDownAZ,
  ArrowDownWideNarrow,
  ArrowUp10,
  ArrowUpZA,
  CalendarPlus,
} from "lucide-react";
import { Select } from "@/components/ui/select";
import { LIST_SORT_OPTIONS, type ListSortOrder } from "@/lib/listSort";

/** Lists page sort control (Recently Updated / Created, name, item count). */
export function ListSortSelect({
  value,
  onChange,
  className,
}: {
  value: ListSortOrder;
  onChange: (value: ListSortOrder) => void;
  className?: string;
}) {
  return (
    <Select
      size="sm"
      value={value}
      onChange={(e) => onChange(e.target.value as ListSortOrder)}
      className={className}
      icons={{
        updated: (
          <ArrowDownWideNarrow className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />
        ),
        created: <CalendarPlus className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
        name_asc: <ArrowDownAZ className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
        name_desc: <ArrowUpZA className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
        items_desc: <ArrowDown10 className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
        items_asc: <ArrowUp10 className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
      }}
    >
      {LIST_SORT_OPTIONS.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </Select>
  );
}
