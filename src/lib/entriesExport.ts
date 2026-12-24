import type { DiaryEntryItem } from "@/types";

function csvCell(value: unknown): string {
  const text = String(value ?? "");
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** CSV export for selected diary entries (one row per log/review). */
export function entriesToCsv(entries: DiaryEntryItem[]): string {
  const header = [
    "Logged Date",
    "Date Precision",
    "Title",
    "Year",
    "Type",
    "Status",
    "Rating",
    "Rewatch",
    "Spoilers",
    "Review",
    "Tags",
  ];
  const rows = entries.map((entry) =>
    [
      entry.logged_date ?? "",
      entry.date_precision ?? "",
      entry.title,
      entry.year ?? "",
      entry.media_type,
      entry.status ?? "",
      entry.tier ?? "",
      entry.is_rewatch ? "yes" : "no",
      entry.has_spoilers ? "yes" : "no",
      entry.body ?? "",
      (entry.tags ?? []).join(", "),
    ]
      .map(csvCell)
      .join(","),
  );
  return [header.join(","), ...rows].join("\n");
}
