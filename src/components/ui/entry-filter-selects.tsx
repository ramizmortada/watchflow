import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  BookOpen,
  FileText,
  ListFilter,
} from "lucide-react";
import { Select } from "@/components/ui/select";

export type EntryTypeFilter = "all" | "logs_only" | "reviews_only";
export type EntrySortOrder = "newest" | "oldest";

export function EntryTypeFilterSelect({
  value,
  onChange,
  className,
}: {
  value: EntryTypeFilter;
  onChange: (value: EntryTypeFilter) => void;
  className?: string;
}) {
  return (
    <Select
      size="sm"
      value={value}
      onChange={(e) => onChange(e.target.value as EntryTypeFilter)}
      className={className}
      icons={{
        all: <ListFilter className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
        logs_only: <BookOpen className="h-3.5 w-3.5 text-emerald-400" />,
        reviews_only: <FileText className="h-3.5 w-3.5 text-sky-400" />,
      }}
    >
      <option value="all">All Entries</option>
      <option value="logs_only">Logs Only</option>
      <option value="reviews_only">Reviews & Notes</option>
    </Select>
  );
}

export function EntrySortSelect({
  value,
  onChange,
  className,
}: {
  value: EntrySortOrder;
  onChange: (value: EntrySortOrder) => void;
  className?: string;
}) {
  return (
    <Select
      size="sm"
      value={value}
      onChange={(e) => onChange(e.target.value as EntrySortOrder)}
      className={className}
      icons={{
        newest: <ArrowDownWideNarrow className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
        oldest: <ArrowUpNarrowWide className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
      }}
    >
      <option value="newest">Newest First</option>
      <option value="oldest">Oldest First</option>
    </Select>
  );
}
