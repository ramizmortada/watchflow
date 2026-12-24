/** Parse a comma-separated tag input into a clean, deduped list. */
export function parseTagInput(raw: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(",")) {
    const clean = part.trim().replace(/^#+/, "").trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

/** Render stored tags back into the comma-separated editor value. */
export function formatTagInput(tags?: string[] | null): string {
  return (tags ?? []).join(", ");
}
