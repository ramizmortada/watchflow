// Tag helpers check (no test runner needed). Usage: npm run check:tags
import {
  addTags,
  canonicalTag,
  cleanTag,
  collectTagOptions,
  filterTagSuggestions,
  formatTagInput,
  hasTag,
  matchesTagFilter,
  normalizeTagKey,
  parseTagInput,
  removeTag,
  renameTagInList,
  toggleTagFilter,
} from "../src/lib/tags.ts";

let passed = 0;
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    console.error(`FAIL ${label}\n  expected ${e}\n  actual   ${a}`);
    process.exit(1);
  }
  passed += 1;
}

// ----- parsing & cleaning ---------------------------------------------------
eq(parseTagInput(" sci-fi, #rewatch ,, SCI-FI, , 2024 "), ["sci-fi", "rewatch", "2024"], "parse: trims, strips #, dedupes case-insensitively");
eq(parseTagInput(""), [], "parse: empty");
eq(parseTagInput(" , # , "), [], "parse: only separators");
eq(parseTagInput("sci-fi,sci-fi"), ["sci-fi"], "parse: exact duplicates");
eq(formatTagInput(["a", "b"]), "a, b", "format: joins");
eq(formatTagInput(null), "", "format: null");
eq(normalizeTagKey("  ##Sci-Fi "), "sci-fi", "key: trims, strips #, lowercases");
eq(cleanTag("  ##Sci-Fi "), "Sci-Fi", "cleanTag: keeps casing");
eq(cleanTag(" # "), "", "cleanTag: empty");

// ----- collectTagOptions ----------------------------------------------------
const options = collectTagOptions([
  ["Sci-Fi", "Rewatch", "sci-fi"],
  null,
  undefined,
  [],
  ["sci-fi", "Favorites"],
  ["Rewatch"],
]);
eq(options, [
  { name: "Rewatch", count: 2 },
  { name: "Sci-Fi", count: 2 },
  { name: "Favorites", count: 1 },
], "collect: counts once per item, first casing wins, sorted by count desc then name");
eq(collectTagOptions([["Beta", "Alpha"]]), [
  { name: "Alpha", count: 1 },
  { name: "Beta", count: 1 },
], "collect: ties sorted by name");

// ----- filter matching ------------------------------------------------------
eq(matchesTagFilter(["Sci-Fi"], []), true, "match: empty selection matches all");
eq(matchesTagFilter([], ["sci-fi"]), false, "match: untagged item doesn't match");
eq(matchesTagFilter(null, ["sci-fi"]), false, "match: null tags");
eq(matchesTagFilter(["Sci-Fi", "Rewatch"], ["REWATCH"]), true, "match: case-insensitive OR");
eq(matchesTagFilter(["Other"], ["sci-fi", "rewatch"]), false, "match: OR requires one hit");

// ----- filter toggling ------------------------------------------------------
eq(toggleTagFilter([], " #Sci-Fi "), ["Sci-Fi"], "toggle: adds cleaned tag");
eq(toggleTagFilter(["sci-fi", "Rewatch"], "SCI-FI"), ["Rewatch"], "toggle: removes case-insensitively");
eq(toggleTagFilter(["Sci-Fi"], "   "), ["Sci-Fi"], "toggle: blank tag is a no-op");
const source = ["Sci-Fi"];
const toggled = toggleTagFilter(source, "Rewatch");
eq(toggled, ["Sci-Fi", "Rewatch"], "toggle: appends");
eq(source, ["Sci-Fi"], "toggle: source list not mutated");

// ----- add / remove / has ---------------------------------------------------
eq(addTags(["Sci-Fi"], "rewatch, #SCI-FI, 2024"), ["Sci-Fi", "rewatch", "2024"], "addTags: appends new tags, skips duplicates");
eq(addTags([], " , "), [], "addTags: blank input");
eq(removeTag(["Sci-Fi", "Rewatch"], "sci-fi"), ["Rewatch"], "removeTag: case-insensitive");
eq(removeTag(["Sci-Fi"], ""), ["Sci-Fi"], "removeTag: blank is a no-op");
eq(hasTag(["Sci-Fi"], "SCI-FI"), true, "hasTag: match");
eq(hasTag(null, "sci-fi"), false, "hasTag: null");
eq(hasTag(["Sci-Fi"], " "), false, "hasTag: blank");

// ----- rename inside a list -------------------------------------------------
eq(renameTagInList(["Sci-Fi", "Rewatch"], "sci-fi", "Science Fiction"), ["Science Fiction", "Rewatch"], "rename: replaces matching tag");
eq(renameTagInList(["sci-fi", "Sci-Fi", "Rewatch"], "sci-fi", "Science Fiction"), ["Science Fiction", "Rewatch"], "rename: merges duplicates");
eq(renameTagInList(["Sci-Fi", "Rewatch"], "rewatch", "REWATCH"), ["Sci-Fi", "REWATCH"], "rename: case-only change");
eq(renameTagInList(["Sci-Fi", "Science Fiction"], "sci-fi", "Science Fiction"), ["Science Fiction"], "rename: merges with existing name");
eq(renameTagInList(["a"], "b", "c"), ["a"], "rename: no match leaves list unchanged");
eq(renameTagInList(null, "a", "b"), [], "rename: null input");
eq(renameTagInList(["a"], "a", "  "), ["a"], "rename: empty new name leaves list unchanged");
eq(renameTagInList(["a"], "", "b"), ["a"], "rename: empty old name leaves list unchanged");

// ----- suggestions & canonical casing ---------------------------------------
eq(filterTagSuggestions(options, "", ["REWATCH"]), [
  { name: "Sci-Fi", count: 2 },
  { name: "Favorites", count: 1 },
], "suggestions: excludes selected tags");
eq(filterTagSuggestions(options, " sci ", []), [
  { name: "Sci-Fi", count: 2 },
], "suggestions: filters by query, case-insensitive");
eq(filterTagSuggestions(options, "zzz", []), [], "suggestions: no matches");
eq(canonicalTag(options, "SCI-FI"), "Sci-Fi", "canonical: reuses existing casing");
eq(canonicalTag(options, "  #New Tag "), "New Tag", "canonical: cleans new tag");
eq(canonicalTag(options, "   "), "", "canonical: blank");

console.log(`Tag helpers: ${passed} checks passed.`);
