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

export function normalizeTagKey(tag: string): string {
  return tag.trim().replace(/^#+/, "").trim().toLowerCase();
}

/** Clean a single tag the same way the backends do, keeping its casing. */
export function cleanTag(tag: string): string {
  return tag.trim().replace(/^#+/, "").trim();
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
  return [...selected, cleanTag(tag)];
}

/** Append comma-separated tags to an existing list, skipping duplicates. */
export function addTags(current: string[], raw: string): string[] {
  const seen = new Set(current.map(normalizeTagKey));
  const out = [...current];
  for (const tag of parseTagInput(raw)) {
    const key = normalizeTagKey(tag);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
  }
  return out;
}

/** Remove a tag from a list case-insensitively. */
export function removeTag(current: string[], tag: string): string[] {
  const key = normalizeTagKey(tag);
  if (!key) return current;
  return current.filter((t) => normalizeTagKey(t) !== key);
}

/** Whether a tag list contains the given tag (case-insensitive). */
export function hasTag(tags: string[] | null | undefined, tag: string): boolean {
  const key = normalizeTagKey(tag);
  if (!key || !tags) return false;
  return tags.some((t) => normalizeTagKey(t) === key);
}

/**
 * Rename a tag inside one item's tag list. Matching rows take the new casing;
 * if another tag with the same new key already exists it is merged/deduped.
 */
export function renameTagInList(
  tags: string[] | null | undefined,
  oldTag: string,
  newTag: string,
): string[] {
  const oldKey = normalizeTagKey(oldTag);
  const newName = cleanTag(newTag);
  const newKey = normalizeTagKey(newName);
  if (!oldKey || !newKey) return [...(tags ?? [])];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of tags ?? []) {
    const key = normalizeTagKey(raw);
    const next = key === oldKey ? newName : cleanTag(raw);
    const nextKey = normalizeTagKey(next);
    if (!nextKey || seen.has(nextKey)) continue;
    seen.add(nextKey);
    out.push(next);
  }
  return out;
}

/** Suggestions for a tag input: exclude already-picked tags, filter by query. */
export function filterTagSuggestions(
  options: TagOption[],
  query: string,
  selected: string[],
): TagOption[] {
  const q = normalizeTagKey(query);
  const selectedKeys = new Set(selected.map(normalizeTagKey));
  return options.filter((option) => {
    const key = normalizeTagKey(option.name);
    if (!key || selectedKeys.has(key)) return false;
    return !q || key.includes(q);
  });
}

/** Use the existing tag casing when it matches case-insensitively. */
export function canonicalTag(options: TagOption[], name: string): string {
  const key = normalizeTagKey(name);
  if (!key) return "";
  const match = options.find((option) => normalizeTagKey(option.name) === key);
  return match ? match.name : cleanTag(name);
}
