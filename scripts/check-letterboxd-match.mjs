// Letterboxd import matching rule checks (no test runner needed).
// Usage: npm run check:letterboxd-match
import {
  candidateHasTitle,
  decideFilmMatch,
  MATCH_YEAR_TOLERANCE,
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
  // One exact-year result plus same-title results from other years is safe:
  // the same-year film is the one the user logged (e.g. Dune 2021, not 1984).
  const d = decideFilmMatch(
    [cand(1, "Dune", 1984), cand(2, "Dune", 2021)],
    { title: "Dune", year: 2021 },
  );
  eq(d.kind, "match", "same-year plus older same-title: matches the same-year film");
  eq(d.kind === "match" ? d.match.tmdb_id : null, 2, "same-year match picks the 2021 film");
}
{
  // Three same-title results where only one is from the film's year.
  const d = decideFilmMatch(
    [cand(1, "The Mummy", 1932), cand(2, "The Mummy", 1999), cand(3, "The Mummy", 2017)],
    { title: "The Mummy", year: 1999 },
  );
  eq(d.kind, "match", "unique exact-year among several remakes: matches");
  eq(d.kind === "match" ? d.match.tmdb_id : null, 2, "unique exact-year: picks 1999");
}

// ----- unique same-title in a nearby year → match ------------------------
{
  eq(MATCH_YEAR_TOLERANCE, 2, "tolerance is two years");
  // Letterboxd 2014 (festival) vs TMDB 2015 (release), e.g. Goodnight Mommy.
  const d = decideFilmMatch([cand(1, "Goodnight Mommy", 2015)], {
    title: "Goodnight Mommy",
    year: 2014,
  });
  eq(d.kind, "match", "nearby year: one year off matches");
  eq(d.kind === "match" ? d.match.tmdb_id : null, 1, "nearby year: picks the only result");
}
{
  const d = decideFilmMatch([cand(1, "Room 666", 1985)], { title: "Room 666", year: 1982 });
  eq(d.kind, "review", "nearby year: three years off still needs review");
  eq(d.kind === "review" ? d.reason : null, "other-year", "nearby year: three years off reason");
}
{
  // Unique result inside tolerance, other same-name films far away: match.
  const d = decideFilmMatch(
    [cand(1, "Shadows", 1960), cand(2, "Shadows", 1930), cand(3, "Shadows", 1951)],
    { title: "Shadows", year: 1959 },
  );
  eq(d.kind, "match", "nearby year: unique in tolerance despite distant namesakes");
  eq(d.kind === "match" ? d.match.tmdb_id : null, 1, "nearby year: picks the in-tolerance result");
}
{
  // Two same-title results without an exact-year match but both inside the
  // tolerance window cannot be told apart.
  const d = decideFilmMatch(
    [cand(1, "The Fall", 2008), cand(2, "The Fall", 2006), cand(3, "The Fall", 1990)],
    { title: "The Fall", year: 2007 },
  );
  eq(d.kind, "review", "nearby year: two close results need review");
  eq(d.kind === "review" ? d.reason : null, "ambiguous", "nearby year: two close results reason");
  eq(
    d.kind === "review" ? d.candidates.map((c) => c.tmdb_id) : [],
    [1, 2, 3],
    "nearby year: closest year first",
  );
  eq(
    d.kind === "review" ? reviewReasonText(d.reason, { title: "The Fall", year: 2007 }, d.candidates) : "",
    'TMDB has 2 titles named "The Fall" within 2 years of 2007 (2006, 2008).',
    "nearby year: two close results text",
  );
}
{
  // Two exact-year results stay ambiguous even if another year is nearby.
  const d = decideFilmMatch(
    [cand(1, "Hush", 2016), cand(2, "Hush", 2016), cand(3, "Hush", 2015)],
    { title: "Hush", year: 2016 },
  );
  eq(d.kind, "review", "nearby year: two exact-year results still need review");
  eq(d.kind === "review" ? d.reason : null, "ambiguous", "nearby year: exact-year ambiguity reason");
  eq(
    d.kind === "review" ? reviewReasonText(d.reason, { title: "Hush", year: 2016 }, d.candidates) : "",
    'TMDB has 2 different titles named "Hush (2016)".',
    "nearby year: exact-year ambiguity text",
  );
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
{
  // The real Joel Haver film is 2020; TMDB's same-name entry is 2017. The
  // three-year gap is outside the tolerance, so it is not auto-matched.
  const d = decideFilmMatch([cand(5, "Pretend That You Love Me", 2017)], {
    title: "Pretend That You Love Me",
    year: 2020,
  });
  eq(d.kind, "review", "Joel Haver 2020 vs 2017: three-year gap stays in review");
  eq(d.kind === "review" ? d.reason : null, "other-year", "Joel Haver 2020 vs 2017: reason");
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
  tmdbLinkMatchesFilm({ title: "Goodnight Mommy", year: 2015 }, { title: "Goodnight Mommy", year: 2014 }),
  "link: one-year release difference accepts",
);
ok(
  tmdbLinkMatchesFilm({ title: "The Substance", year: 2025 }, { title: "The Substance", year: 2024 }),
  "link: one-year difference accepts",
);
ok(
  tmdbLinkMatchesFilm({ title: "Shadows", year: 1960 }, { title: "Shadows", year: 1958 }),
  "link: two-year difference accepts",
);
ok(
  !tmdbLinkMatchesFilm({ title: "Room 666", year: 1985 }, { title: "Room 666", year: 1982 }),
  "link: three-year difference rejects",
);
ok(
  !tmdbLinkMatchesFilm(
    { title: "Pretend That You Love Me", year: 2017 },
    { title: "Pretend That You Love Me", year: 2020 },
  ),
  "link: Joel Haver 2020 vs 2017 rejects",
);
ok(
  !tmdbLinkMatchesFilm({ title: "The Substance", year: 2024 }, { title: "The Substance", year: 2030 }),
  "link: large year mismatch rejects",
);
ok(
  tmdbLinkMatchesFilm({ title: "The Substance", year: null }, { title: "The Substance", year: 2024 }),
  "link: unknown TMDB year accepts a matching title",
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
