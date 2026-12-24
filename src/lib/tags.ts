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

function normalizeTagKey(tag: string): string {
  return tag.trim().replace(/^#+/, "").trim().toLowerCase();
}

export interface TagOption {
  name: string;
  count: number;
}

/**
 * Collect unique tag options from a list of tag arrays, preserving the first
 * casing seen and counting how many items carry each tag (case-insensitive).
 * Sorted by count desc, then name asc.
 */
export function collectTagOptions(
  tagLists: Iterable<string[] | null | undefined>,
): TagOption[] {
  const counts = new Map<string, { name: string; count: number }>();
  for (const tags of tagLists) {
    if (!tags || tags.length === 0) continue;
    const seenInItem = new Set<string>();
    for (const raw of tags) {
      const key = normalizeTagKey(raw);
      if (!key || seenInItem.has(key)) continue;
      seenInItem.add(key);
      const existing = counts.get(key);
      if (existing) existing.count += 1;
      else counts.set(key, { name: raw.trim().replace(/^#+/, "").trim(), count: 1 });
    }
  }
  return Array.from(counts.values()).sort(
    (a, b) => b.count - a.count || a.name.localeCompare(b.name),
  );
}

/**
 * OR-matching tag filter: an item matches when selected is empty or any of its
 * tags equals any selected tag (case-insensitive).
 */
export function matchesTagFilter(
  tags: string[] | null | undefined,
  selected: string[],
): boolean {
  if (selected.length === 0) return true;
  if (!tags || tags.length === 0) return false;
  const selectedKeys = new Set(selected.map(normalizeTagKey));
  return tags.some((tag) => selectedKeys.has(normalizeTagKey(tag)));
}

/** Toggle a tag in the active filter list (case-insensitive, keeps display casing). */
export function toggleTagFilter(selected: string[], tag: string): string[] {
  const key = normalizeTagKey(tag);
  if (!key) return selected;
  const exists = selected.some((t) => normalizeTagKey(t) === key);
  if (exists) return selected.filter((t) => normalizeTagKey(t) !== key);
  return [...selected, tag.trim().replace(/^#+/, "").trim()];
}
