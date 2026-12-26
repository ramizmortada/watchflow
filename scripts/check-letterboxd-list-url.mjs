// Letterboxd public list URL parser check (no test runner needed).
// Usage: npm run check:letterboxd-list-url
import {
  decodeHtmlEntities,
  letterboxdListArchiveFromPages,
  normalizeLetterboxdListUrl,
  parseLetterboxdListPages,
} from "../src/lib/letterboxdListPage.ts";
import {
  buildLetterboxdImportPlan,
  isSingleLetterboxdListArchive,
  orderedListItems,
} from "../src/lib/letterboxdPlan.ts";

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

// ---------- URL validation / canonicalisation ----------
const LIST_URL = "https://letterboxd.com/ramizmortada/list/films-i-designed-tribute-posters-for/";
eq(normalizeLetterboxdListUrl(LIST_URL), LIST_URL, "canonical list URL accepted");
eq(normalizeLetterboxdListUrl("  " + LIST_URL + "  "), LIST_URL, "surrounding whitespace trimmed");
eq(
  normalizeLetterboxdListUrl("letterboxd.com/friend/list/best-of-2024"),
  "https://letterboxd.com/friend/list/best-of-2024/",
  "missing scheme gets https and trailing slash",
);
eq(
  normalizeLetterboxdListUrl("https://www.letterboxd.com/friend/list/best-of-2024/page/2/?sort=added#top"),
  "https://letterboxd.com/friend/list/best-of-2024/",
  "www host, sub-page, query and hash collapse to list URL",
);
eq(
  normalizeLetterboxdListUrl("https://letterboxd.com/friend/list/best-of-2024/detail/"),
  "https://letterboxd.com/friend/list/best-of-2024/",
  "detail view collapses to list URL",
);
for (const bad of [
  "",
  "not a url",
  "https://example.com/friend/list/best-of-2024/",
  "https://letterboxd.com/friend/",
  "https://letterboxd.com/friend/list/",
  "https://letterboxd.com/film/perfect-days-2023/",
  "ftp://letterboxd.com/friend/list/x/",
  "javascript:alert(1)",
  "https://letterboxd.com/friend/list/bad slug/",
]) {
  eq(normalizeLetterboxdListUrl(bad), null, `rejected: ${bad || "(empty)"}`);
}

// ---------- entity handling ----------
eq(decodeHtmlEntities("Perfect Days &amp; &#233;t&#xE9; &quot;OK&quot; &rsquo;"), 'Perfect Days & été "OK" ’', "named, decimal and hex entities");
eq(decodeHtmlEntities("&unknown; stays"), "&unknown; stays", "unknown entity untouched");

// ---------- page parsing ----------
function poster(name, slug, extra = "") {
  return `<li class="posteritem" data-owner-rating="10"> <div class="react-component" data-component-class="LazyPoster" data-item-name="${name}" data-item-slug="${slug}" data-item-link="/film/${slug}/" data-postered-identifier='{&quot;lid&quot;:&quot;ATh8&quot;}' data-list-index="0" ${extra}> <div class="poster film-poster"> <img src="x.png" alt="poster"/> </div> </div> </li>`;
}

const page1 = `<!DOCTYPE html><html><head>
<title>&lrm;films i designed tribute posters for, a list of films by Ramiz Mortada &bull; Letterboxd</title>
<meta property="og:title" content="films i designed tribute posters for">
</head><body>
<div class="list-title-intro"><h1 class="title-1 prettify">films i designed tribute posters for</h1>
<div class="body-text -prose -hero clear js-collapsible-text" data-full-text-url="#list-notes">
<p>A list of some of my favorite films I&rsquo;ve been creating posters for.</p><p>See them on Instagram:<br /><a href="https://www.instagram.com/ramizdesign/" rel="nofollow">www.instagram.com/ramizdesign/</a></p>
</div></div>
<ul class="poster-list -p125 -grid">
${poster("Perfect Days (2023)", "perfect-days-2023")}
${poster("August in the Water (1995)", "august-in-the-water")}
${poster("Am&amp;lie (2001)", "amelie-2001")}
</ul>
<div class="promo"><p class="body-text">Promo copy that is not the list description.</p></div>
</body></html>`;

const page2 = `<html><body><h1 class="title-1 prettify">Should Not Override Page One</h1>
<ul class="poster-list">
${poster("Cure (1997)", "cure")}
${poster("The Bear", "the-bear")}
${poster("Valhalla Rising (2009)", "valhalla-rising")}
</ul></body></html>`;

const list = parseLetterboxdListPages([page1, page2], LIST_URL);
eq(list.name, "films i designed tribute posters for", "list name from h1");
eq(list.description, "A list of some of my favorite films I’ve been creating posters for.\n\nSee them on Instagram:\nwww.instagram.com/ramizdesign/", "description from notes block, links dropped, breaks kept");
eq(list.url, LIST_URL, "list URL kept");
eq(list.tags, [], "no tags from page");
eq(list.items.length, 6, "all items from both pages");
eq(list.items[0], { title: "Perfect Days", year: 2023, uri: "https://letterboxd.com/film/perfect-days-2023/", position: 1 }, "first item parsed");
eq(list.items.map((i) => i.title), ["Perfect Days", "August in the Water", "Am&lie", "Cure", "The Bear", "Valhalla Rising"], "titles decoded and kept in page order");
eq(list.items.map((i) => i.year), [2023, 1995, 2001, 1997, undefined, 2009], "years split from names");
eq(list.items.map((i) => i.position), [1, 2, 3, 4, 5, 6], "positions run across pages");

// Title with a parenthetical year inside, and missing link falling back to slug.
const edge = `<html><body><ul>
<li class="posteritem"><div data-component-class="LazyPoster" data-item-name="2001: A Space Odyssey (1968)" data-item-slug="2001-a-space-odyssey"></div></li>
<li class="posteritem"><div data-component-class="LazyPoster" data-item-link="/film/no-name-entry/" data-item-name=""></div></li>
<li class="posteritem"><div data-component-class="LazyPoster" data-item-name="Film Without Link (2020)" data-item-slug="film-without-link"></div></li>
</ul></body></html>`;
const edgeList = parseLetterboxdListPages([edge]);
eq(edgeList.name, "Imported List", "fallback name when page has no title");
eq(edgeList.description, undefined, "no description when notes block absent");
eq(edgeList.items, [
  { title: "2001: A Space Odyssey", year: 1968, uri: "https://letterboxd.com/film/2001-a-space-odyssey/", position: 1 },
  { title: "Film Without Link", year: 2020, uri: "https://letterboxd.com/film/film-without-link/", position: 2 },
], "slug fallback used, empty name skipped, positions contiguous");

// Fallback to og:title when the h1 is absent, and the <title> fallback after that.
const ogOnly = `<html><head><meta content="OG List Name" property="og:title"></head><body></body></html>`;
eq(parseLetterboxdListPages([ogOnly]).name, "OG List Name", "og:title fallback");
const titleOnly = `<html><head><title>&lrm;A Quiet List, a list of films by Someone &bull; Letterboxd</title></head><body></body></html>`;
eq(parseLetterboxdListPages([titleOnly]).name, "A Quiet List", "<title> fallback");
eq(parseLetterboxdListPages([]).items, [], "no pages -> empty list");

// ---------- archive + plan integration ----------
const archive = letterboxdListArchiveFromPages([page1, page2], LIST_URL);
eq(isSingleLetterboxdListArchive(archive), true, "URL import is a single-list archive");
const plan = buildLetterboxdImportPlan(archive);
const listSections = plan.sections.filter((s) => s.kind === "list");
eq(listSections.length, 1, "plan has exactly one list section");
eq(plan.sections.filter((s) => s.kind !== "list").every((s) => s.count === 0), true, "no non-list rows in a URL import");
eq(listSections[0].count, 6, "plan section count");
eq(listSections[0].listName, "films i designed tribute posters for", "plan uses parsed list name");
eq(plan.uniqueFilms, 6, "unique film count");
eq(orderedListItems(archive.lists[0]).map(({ item, sortOrder }) => [item.title, sortOrder]), [
  ["Perfect Days", 1],
  ["August in the Water", 2],
  ["Am&lie", 3],
  ["Cure", 4],
  ["The Bear", 5],
  ["Valhalla Rising", 6],
], "import order follows Letterboxd list order (1-based positions)");

console.log(`check:letterboxd-list-url - ${passed} assertions passed`);
