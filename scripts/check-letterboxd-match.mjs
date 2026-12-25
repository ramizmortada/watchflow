// Letterboxd import matching rule checks (no test runner needed).
// Usage: npm run check:letterboxd-match
import {
  candidateHasTitle,
  decideFilmMatch,
  normalizeTitle,
  reviewReasonText,
  tmdbLinkMatchesFilm,
} from "../src/lib/letterboxdMatch.ts";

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
function ok(cond, label) {
  if (!cond) {
    console.error(`FAIL ${label}`);
    process.exit(1);
  }
  passed += 1;
}

function cand(id, title, year, extra = {}) {
  return {
    tmdb_id: id,
    media_type: "movie",
    title,
    original_title: title,
    year,
    overview: null,
    poster_url: null,
    ...extra,
  };
}

// ----- normalizeTitle -------------------------------------------------
eq(normalizeTitle("The Call"), "the call", "normalize: case");
eq(normalizeTitle("  THE   CALL  "), "the call", "normalize: whitespace");
eq(normalizeTitle("Amélie"), "amelie", "normalize: diacritics");
eq(normalizeTitle("Léon: The Professional"), "leon the professional", "normalize: punctuation");
eq(normalizeTitle("Don't Look Up"), "dont look up", "normalize: apostrophe");
eq(normalizeTitle("Love, Celeste!"), "love celeste", "normalize: punctuation ends");
eq(normalizeTitle("Me & You"), "me and you", "normalize: ampersand");
eq(normalizeTitle(""), "", "normalize: empty");
eq(normalizeTitle("!!!"), "", "normalize: punctuation only");
eq(normalizeTitle("Parasite"), normalizeTitle("PARASITE"), "normalize: stable key");

// ----- title equality --------------------------------------------------
ok(candidateHasTitle(cand(1, "The Call", 2025), "the call"), "title: case-insensitive");
ok(!candidateHasTitle(cand(1, "The Call of the Wild", 2020), "The Call"), "title: not a prefix match");
ok(candidateHasTitle(cand(1, "The Call", 2025, { original_title: "L'Appel" }), "The Call"), "title: title match");
ok(candidateHasTitle(cand(1, "L'Appel", 2025, { original_title: "The Call" }), "The Call"), "title: original_title match");
ok(candidateHasTitle(cand(1, "Léon", 1994), "Leon"), "title: diacritics on candidate");
ok(!candidateHasTitle(cand(1, "The Text", 2024), ""), "title: empty film title never matches");

// ----- unique same-title + exact year → match --------------------------
{
  const candidates = [
    cand(481848, "The Call of the Wild", 2020),
    cand(158011, "The Call", 2013),
    cand(496243, "Parasite", 2019, { original_title: "기생충" }),
  ];
  const d = decideFilmMatch(candidates, { title: "Parasite", year: 2019 });
  eq(d.kind, "match", "unique: Parasite 2019 matches");
  eq(d.kind === "match" ? d.match.tmdb_id : null, 496243, "unique: picks the exact-title result");
}
{
  // Original title counts as the same title.
  const d = decideFilmMatch(
    [cand(7, "L'Appel", 2025, { original_title: "The Call" }), cand(9, "Another", 2025)],
    { title: "The Call", year: 2025 },
  );
  eq(d.kind, "match", "unique: original_title provides the unique same-title result");
  eq(d.kind === "match" ? d.match.tmdb_id : null, 7, "unique: original_title match id");
}
{
  // Only one same-title result and it is in the same year, even if other
  // different-title results share the year.
  const d = decideFilmMatch(
    [cand(10, "The Waking Call", 2025), cand(11, "The Call", 2025), cand(12, "Call of the Void", 2025)],
    { title: "The Call", year: 2025 },
  );
  eq(d.kind, "match", "unique: different-title results do not block a match");
  eq(d.kind === "match" ? d.match.tmdb_id : null, 11, "unique: picks id 11");
}

// ----- several same-title results (The Call 2025) → review --------------
{
  const call2025 = [
    cand(1556927, "The Call", 2025),
    cand(20981, "The Call of Cthulhu", 2006),
    cand(1550676, "The Waking Call", 2025),
    cand(1565101, "The Call", 2025),
    cand(1522954, "The Call", 2025),
    cand(1469778, "The Call", 2025),
    cand(1799718, "THE CALL", 2025),
    cand(158011, "The Call", 2013),
  ];
  const d = decideFilmMatch(call2025, { title: "The Call", year: 2025 });
  eq(d.kind, "review", "call 2025: several same-title results need review");
  eq(d.kind === "review" ? d.reason : null, "ambiguous", "call 2025: reason ambiguous");
  eq(
    d.kind === "review" ? d.candidates.map((c) => c.tmdb_id) : [],
    [1469778, 1522954, 1556927, 1565101, 1799718, 158011],
    "call 2025: same-year candidates first, older year last",
  );
  eq(
    d.kind === "review" ? reviewReasonText(d.reason, { title: "The Call", year: 2025 }, d.candidates) : "",
    'TMDB has 5 different titles named "The Call (2025)".',
    "call 2025: reason text",
  );
}

// ----- same title only in another year → review -------------------------
{
  const d = decideFilmMatch(
    [
      cand(158011, "The Call", 2013),
      cand(638782, "Accept the Call", 2019),
      cand(1079186, "The Call", 2019),
    ],
    { title: "The Call", year: 2026 },
  );
  eq(d.kind, "review", "other year: needs review");
  eq(d.kind === "review" ? d.reason : null, "other-year", "other year: reason");
  eq(
    d.kind === "review" ? d.candidates.map((c) => c.tmdb_id) : [],
    [1079186, 158011],
    "other year: closest year first",
  );
  eq(
    d.kind === "review" ? reviewReasonText(d.reason, { title: "The Call", year: 2026 }, d.candidates) : "",
    'TMDB has "The Call" only from another year (2019, 2013).',
    "other year: reason text",
  );
}
{
  // Same-title result with no year cannot confirm the year.
  const d = decideFilmMatch([cand(575604, "The Call", null)], { title: "The Call", year: 2020 });
  eq(d.kind, "review", "missing candidate year: needs review");
  eq(d.kind === "review" ? d.reason : null, "other-year", "missing candidate year: reason");
  eq(
    d.kind === "review" ? reviewReasonText(d.reason, { title: "The Call", year: 2020 }, d.candidates) : "",
    'TMDB has "The Call" only with an unknown year.',
    "missing candidate year: reason text",
  );
}
{
  // One exact-year result plus same-title results from other years is still ambiguous.
  const d = decideFilmMatch(
    [cand(1, "Dune", 1984), cand(2, "Dune", 2021)],
    { title: "Dune", year: 2021 },
  );
  eq(d.kind, "review", "same-year plus older same-title: needs review");
  eq(d.kind === "review" ? d.candidates[0].tmdb_id : null, 2, "same-year candidate sorted first");
}

// ----- no same-title result → none --------------------------------------
{
  // The Text (2024): TMDB only has differently named "Text" style titles.
  const d = decideFilmMatch(
    [
      cand(900, "Text", 2024),
      cand(901, "The Next Text", 2024),
      cand(902, "The Subtext", 2023),
      cand(903, "Text Me When You Get Home", 2024),
    ],
    { title: "The Text", year: 2024 },
  );
  eq(d.kind, "none", "The Text 2024: no same-title result");
}
{
  const d = decideFilmMatch([], { title: "Anything", year: 2024 });
  eq(d.kind, "none", "empty results: none");
}
{
  // Same-title in another year only: no match, no exact-year candidate.
  const d = decideFilmMatch([cand(5, "Pretend That You Love Me", 2017)], {
    title: "Pretend That You Love Me",
    year: 2025,
  });
  eq(d.kind, "review", "Joel Haver style: title exists but from another year");
  eq(d.kind === "review" ? d.reason : null, "other-year", "Joel Haver style: other-year reason");
}

// ----- unknown film year → review --------------------------------------
{
  const d = decideFilmMatch([cand(10, "The Call", 2020)], { title: "The Call", year: null });
  eq(d.kind, "review", "unknown film year: review even with a single same-title result");
  eq(d.kind === "review" ? d.reason : null, "ambiguous", "unknown film year: ambiguous reason");
  eq(
    d.kind === "review" ? reviewReasonText(d.reason, { title: "The Call", year: null }, d.candidates) : "",
    'TMDB has 1 title named "The Call" and the year is unknown.',
    "unknown film year: reason text",
  );
}

// ----- Letterboxd TMDB link verification --------------------------------
ok(
  tmdbLinkMatchesFilm({ title: "The Substance", year: 2024 }, { title: "The Substance", year: 2024 }),
  "link: exact title + year",
);
ok(
  tmdbLinkMatchesFilm(
    { title: "The Substance", original_title: "The Substance", year: 2024 },
    { title: "the substance", year: 2024 },
  ),
  "link: case-insensitive title + year",
);
ok(
  tmdbLinkMatchesFilm({ title: "Léon", year: 1994 }, { title: "Leon", year: 1994 }),
  "link: diacritics tolerated",
);
ok(
  !tmdbLinkMatchesFilm({ title: "The Substance", year: 2024 }, { title: "The Substance", year: 2025 }),
  "link: year mismatch rejects",
);
ok(
  tmdbLinkMatchesFilm({ title: "The Substance", original_title: "The Substance", year: 2024 }, { title: "The Substance", year: null }),
  "link: unknown film year accepts a matching title",
);
ok(
  !tmdbLinkMatchesFilm({ title: "The Call of the Wild", year: 2020 }, { title: "The Call", year: 2025 }),
  "link: different title rejects even with same-ish year",
);
ok(
  tmdbLinkMatchesFilm({ title: "L'Appel", original_title: "The Call", year: 2025 }, { title: "The Call", year: 2025 }),
  "link: original_title agrees",
);
ok(
  tmdbLinkMatchesFilm({ title: "The Call", year: 2025 }, { title: "The Call", year: null }),
  "link: unknown film year, title agrees",
);

console.log(`letterboxd match checks passed: ${passed}`);
