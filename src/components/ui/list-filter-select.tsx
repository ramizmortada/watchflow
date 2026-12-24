import { Film, ListFilter, ListOrdered, Users } from "lucide-react";
import { Select } from "@/components/ui/select";

export type ListsFilter = "all" | "media" | "person" | "ranked";

/** Lists page filter (All / Titles / Artists / Ranked), styled like other toolbar filters. */
export function ListFilterSelect({
  value,
  onChange,
  className,
}: {
  value: ListsFilter;
  onChange: (value: ListsFilter) => void;
  className?: string;
}) {
  return (
    <Select
      size="sm"
      value={value}
      onChange={(e) => onChange(e.target.value as ListsFilter)}
      className={className}
      icons={{
        all: (
          <ListFilter className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />
        ),
        media: <Film className="h-3.5 w-3.5 text-emerald-400" />,
        person: <Users className="h-3.5 w-3.5 text-sky-400" />,
        ranked: <ListOrdered className="h-3.5 w-3.5 text-amber-400" />,
      }}
    >
      <option value="all">All Lists</option>
      <option value="media">Titles Lists</option>
      <option value="person">Artists Lists</option>
      <option value="ranked">Ranked Lists</option>
    </Select>
  );
}
