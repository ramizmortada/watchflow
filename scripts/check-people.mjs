// People/credit helper checks (no test runner needed). Usage: npm run check:people
import {
  CREDIT_ROLE_PRESETS,
  creditDraftFromCredit,
  creditDraftsFromCredits,
  creditInputFromDraft,
  creditInputsFromDrafts,
  draftFromChoice,
  effectiveJob,
  hasExactPersonMatch,
  initials,
  isDuplicateCreditDraft,
  linkCreditDraftToTmdb,
  makeCreditDraft,
  moveCreditDraft,
  pickAutoTmdbMatch,
  rankPersonChoices,
  removeCreditDraft,
  roleForCredit,
  rolePreset,
  unlinkCreditDraftTmdb,
  validateCreditDraft,
  validateCreditDrafts,
} from "../src/lib/people.ts";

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

// ----- role presets ---------------------------------------------------------
eq(
  CREDIT_ROLE_PRESETS.map((p) => p.label),
  ["Director", "Creator", "Writer", "Producer", "Actor", "Composer", "Other"],
  "presets: labels and order",
);
const byId = Object.fromEntries(CREDIT_ROLE_PRESETS.map((p) => [p.id, p]));
eq(
  [byId.director.credit_type, byId.director.department, byId.director.job],
  ["crew", "Directing", "Director"],
  "preset: director",
);
eq(
  [byId.creator.credit_type, byId.creator.department, byId.creator.job],
  ["crew", "Production", "Creator"],
  "preset: creator",
);
eq(
  [byId.writer.credit_type, byId.writer.department, byId.writer.job],
  ["crew", "Writing", "Writer"],
  "preset: writer",
);
eq(
  [byId.producer.credit_type, byId.producer.department, byId.producer.job],
  ["crew", "Production", "Producer"],
  "preset: producer",
);
eq(
  [byId.actor.credit_type, byId.actor.department, byId.actor.job],
  ["cast", "Acting", "Actor"],
  "preset: actor",
);
eq(
  [byId.composer.credit_type, byId.composer.department, byId.composer.job],
  ["crew", "Sound", "Composer"],
  "preset: composer",
);
eq(
  [byId.other.credit_type, byId.other.department, byId.other.job],
  ["crew", "Crew", ""],
  "preset: other",
);
eq(rolePreset("missing").id, "other", "preset: unknown falls back to other");

// ----- roleForCredit -------------------------------------------------------
eq(roleForCredit({ credit_type: "cast", job: "Actor" }), "actor", "role: cast -> actor");
eq(
  roleForCredit({ credit_type: "cast", job: "Herself" }),
  "actor",
  "role: cast ignores job",
);
eq(
  roleForCredit({ credit_type: "crew", job: "Director" }),
  "director",
  "role: crew Director",
);
eq(
  roleForCredit({ credit_type: "crew", job: "Series Creator" }),
  "creator",
  "role: Series Creator -> creator",
);
eq(
  roleForCredit({ credit_type: "crew", job: "Screenplay" }),
  "writer",
  "role: Screenplay -> writer",
);
eq(
  roleForCredit({ credit_type: "crew", job: "Executive Producer" }),
  "producer",
  "role: Executive Producer -> producer",
);
eq(
  roleForCredit({ credit_type: "crew", job: "Original Music Composer" }),
  "composer",
  "role: composer fuzzy",
);
eq(
  roleForCredit({ credit_type: "crew", job: "Director of Photography" }),
  "director",
  "role: fuzzy director match",
);
eq(
  roleForCredit({ credit_type: "crew", job: "Stunt Coordinator" }),
  "other",
  "role: unknown crew -> other",
);
eq(roleForCredit({ credit_type: "crew", job: "" }), "other", "role: empty job -> other");

// ----- effectiveJob --------------------------------------------------------
eq(effectiveJob("director"), "Director", "job: preset ignores custom text");
eq(effectiveJob("other", "  Gaffer "), "Gaffer", "job: other trims free text");
eq(effectiveJob("other", "   "), "", "job: other blank");

// ----- drafts from credits -------------------------------------------------
const fromTv = creditDraftFromCredit(
  {
    person_id: 7,
    person_name: "Joel Haver",
    tmdb_person_id: 42,
    photo_local_path: "C:\\cache\\joel.jpg",
    credit_type: "crew",
    job: "Director",
    character: null,
  },
  0,
);
eq(fromTv.personId, 7, "fromCredit: person id kept");
eq(fromTv.tmdbPersonId, 42, "fromCredit: tmdb id kept");
eq(fromTv.name, "Joel Haver", "fromCredit: name");
eq(fromTv.photoPath, "C:\\cache\\joel.jpg", "fromCredit: photo path");
eq(fromTv.roleId, "director", "fromCredit: role");
eq(fromTv.customJob, "", "fromCredit: preset clears custom job");
eq(fromTv.character, "", "fromCredit: null character -> empty string");

const fromOther = creditDraftFromCredit({
  id: 9,
  person_id: 3,
  person_name: "Some Crew",
  credit_type: "crew",
  job: "Gaffer",
});
eq(fromOther.roleId, "other", "fromCredit: unknown job -> other");
eq(fromOther.customJob, "Gaffer", "fromCredit: custom job preserved");
eq(fromOther.key, "existing-9-0", "fromCredit: deterministic key for existing credits");

const fromCast = creditDraftFromCredit({
  id: 4,
  person_id: 5,
  person_name: "Actor A",
  credit_type: "cast",
  job: "Actor",
  character: "  Lead  ",
});
eq(fromCast.roleId, "actor", "fromCredit: cast -> actor");
eq(fromCast.character, "  Lead  ", "fromCredit: character kept raw for editing");

const drafts = creditDraftsFromCredits([
  fromTv,
  { credit_type: "cast", person_name: "No Id", job: "Actor" },
]);
eq(drafts.length, 2, "fromCredits: count");
eq(new Set(drafts.map((d) => d.key)).size, 2, "fromCredits: unique keys");

// ----- inputs from drafts --------------------------------------------------
eq(
  creditInputFromDraft(fromTv, 0),
  {
    credit_type: "crew",
    department: "Directing",
    job: "Director",
    character: null,
    position: 0,
    person_id: 7,
    name: "Joel Haver",
    tmdb_person_id: 42,
  },
  "input: existing local person keeps id, name and link",
);
eq(
  creditInputFromDraft(fromCast, 1),
  {
    credit_type: "cast",
    department: "Acting",
    job: "Actor",
    character: "Lead",
    position: 1,
    person_id: 5,
    name: "Actor A",
  },
  "input: cast trims character, unlinked person has no tmdb id",
);
eq(
  creditInputFromDraft(
    { ...fromTv, tmdbPersonId: null, unlinkTmdb: true },
    0,
  ),
  {
    credit_type: "crew",
    department: "Directing",
    job: "Director",
    character: null,
    position: 0,
    person_id: 7,
    name: "Joel Haver",
    unlink_tmdb: true,
  },
  "input: unlinked local person asks backend to clear the link",
);
eq(
  creditInputFromDraft(linkCreditDraftToTmdb(fromTv, {
    tmdb_id: 77,
    name: "Joel Haver",
    profile_url: "https://img/77.jpg",
  }), 0),
  {
    credit_type: "crew",
    department: "Directing",
    job: "Director",
    character: null,
    position: 0,
    person_id: 7,
    name: "Joel Haver",
    tmdb_person_id: 77,
  },
  "input: overridden link sends the new tmdb id",
);
eq(
  creditInputFromDraft(
    makeCreditDraft({
      personId: null,
      tmdbPersonId: 99,
      name: " TMDB Person ",
      photoPath: null,
      roleId: "composer",
      customJob: "",
      character: "",
    }),
    2,
  ),
  {
    credit_type: "crew",
    department: "Sound",
    job: "Composer",
    character: null,
    position: 2,
    tmdb_person_id: 99,
    name: "TMDB Person",
  },
  "input: tmdb person keeps name",
);
eq(
  creditInputFromDraft(
    makeCreditDraft({
      personId: null,
      tmdbPersonId: null,
      name: "Brand New",
      photoPath: null,
      roleId: "other",
      customJob: "  Colorist ",
      character: "ignored for crew",
    }),
    3,
  ),
  {
    credit_type: "crew",
    department: "Crew",
    job: "Colorist",
    character: null,
    position: 3,
    name: "Brand New",
  },
  "input: new person by name, other job, no character for crew",
);
eq(
  creditInputsFromDrafts([fromTv, fromCast]).map((i) => i.position),
  [0, 1],
  "inputs: positions follow list order",
);

// ----- validation ----------------------------------------------------------
eq(validateCreditDraft(fromTv), null, "validate: valid draft");
eq(
  validateCreditDraft(
    makeCreditDraft({
      personId: null,
      tmdbPersonId: null,
      name: "   ",
      photoPath: null,
      roleId: "director",
      customJob: "",
      character: "",
    }),
  ),
  "Choose or create a person for every credit.",
  "validate: missing name",
);
eq(
  validateCreditDraft(
    makeCreditDraft({
      personId: 1,
      tmdbPersonId: null,
      name: "A",
      photoPath: null,
      roleId: "other",
      customJob: "  ",
      character: "",
    }),
  ),
  'Enter a job for "A" (or pick a role).',
  "validate: Other needs a job",
);
eq(
  validateCreditDrafts([
    fromTv,
    makeCreditDraft({
      personId: null,
      tmdbPersonId: null,
      name: "",
      photoPath: null,
      roleId: "actor",
      customJob: "",
      character: "",
    }),
  ]),
  "Choose or create a person for every credit.",
  "validate: first error wins",
);
eq(validateCreditDrafts([fromTv, fromCast]), null, "validate: all valid");

// ----- reorder/remove ------------------------------------------------------
const a = makeCreditDraft({
  key: "a",
  personId: 1,
  tmdbPersonId: null,
  name: "A",
  photoPath: null,
  roleId: "actor",
  customJob: "",
  character: "",
});
const b = makeCreditDraft({ ...a, key: "b", personId: 2, name: "B" });
const c = makeCreditDraft({ ...a, key: "c", personId: 3, name: "C" });
const list = [a, b, c];
eq(moveCreditDraft(list, 0, 1).map((d) => d.key), ["b", "a", "c"], "move: down");
eq(moveCreditDraft(list, 2, -1).map((d) => d.key), ["a", "c", "b"], "move: up");
eq(moveCreditDraft(list, 0, -1).map((d) => d.key), ["a", "b", "c"], "move: clamp top");
eq(moveCreditDraft(list, 2, 1).map((d) => d.key), ["a", "b", "c"], "move: clamp bottom");
eq(list.map((d) => d.key), ["a", "b", "c"], "move: source not mutated");
eq(removeCreditDraft(list, 1).map((d) => d.key), ["a", "c"], "remove: middle");
eq(removeCreditDraft(list, 9).map((d) => d.key), ["a", "b", "c"], "remove: out of range");
eq(list.map((d) => d.key), ["a", "b", "c"], "remove: source not mutated");

// ----- initials ------------------------------------------------------------
eq(initials("Joel Haver"), "JH", "initials: two words");
eq(initials("  joel   haver  "), "JH", "initials: extra spaces + lowercase");
eq(initials("Cher"), "C", "initials: single word");
eq(initials("Jean-Luc Picard"), "JP", "initials: hyphenated first word uses first letter");
eq(initials("A B C"), "AC", "initials: first and last word");
eq(initials(""), "?", "initials: empty");

// ----- person ranking/merge ------------------------------------------------
const localPeople = [
  {
    id: 10,
    name: "Joel Haver",
    tmdb_person_id: 500,
    photo_local_path: "C:\\cache\\joel.jpg",
    title_count: 4,
  },
  {
    id: 11,
    name: "Joel Local",
    tmdb_person_id: null,
    photo_local_path: null,
    title_count: 0,
  },
];
const tmdbPeople = [
  { tmdb_id: 500, name: "Joel Haver", department: "Acting", profile_url: "https://img/500.jpg", known_for: ["Self"] },
  { tmdb_id: 501, name: "Joel Haver TMDB", department: "Directing", profile_url: null, known_for: ["Film A", "Film B", "Film C"] },
  { tmdb_id: 502, name: "Other Joel", department: null, profile_url: null, known_for: [] },
  { tmdb_id: 502, name: "Duplicate TMDB id", department: "Writing", profile_url: null, known_for: [] },
];
const choices = rankPersonChoices(localPeople, tmdbPeople, " joel ");
eq(
  choices.map((ch) => `${ch.source}:${ch.personId ?? ch.tmdbPersonId ?? "new"}:${ch.name}`),
  [
    "local:10:Joel Haver",
    "local:11:Joel Local",
    "tmdb:501:Joel Haver TMDB",
    "tmdb:502:Other Joel",
    "create:new:joel",
  ],
  "rank: local first, linked/dedup TMDB dropped, create last",
);
eq(choices[0].photoPath, "C:\\cache\\joel.jpg", "rank: local keeps photo path");
eq(choices[0].subtitle, "4 titles", "rank: local subtitle title count");
eq(choices[0].tmdbPersonId, 500, "rank: local keeps tmdb link for dedupe/draft");
eq(choices[1].subtitle, null, "rank: local without titles has no subtitle");
eq(choices[2].profileUrl, null, "rank: tmdb profile url nullable");
eq(choices[2].subtitle, "Directing · Film A, Film B", "rank: tmdb subtitle department + known for limited to 2");
eq(choices[3].subtitle, null, "rank: tmdb without extras has no subtitle");

const noCreate = rankPersonChoices(localPeople, tmdbPeople, "   ");
eq(
  noCreate.map((ch) => ch.source),
  ["local", "local", "tmdb", "tmdb"],
  "rank: blank query adds no create row",
);
eq(
  rankPersonChoices([], [], "Brand New").map((ch) => `${ch.source}:${ch.name}`),
  ["create:Brand New"],
  "rank: no results still offers create",
);
eq(
  hasExactPersonMatch(choices, "  joel haver "),
  true,
  "exact match: existing person",
);
eq(hasExactPersonMatch(choices, "Joel"), false, "exact match: partial is not exact");
eq(hasExactPersonMatch([choices[choices.length - 1]], "joel"), false, "exact match: ignores create row");

// ----- draft from choice + duplicates --------------------------------------
const fromLocal = draftFromChoice(choices[0], "actor");
eq(fromLocal.personId, 10, "draftFromChoice: local person id");
eq(fromLocal.tmdbPersonId, 500, "draftFromChoice: local keeps tmdb id");
eq(fromLocal.name, "Joel Haver", "draftFromChoice: name");
eq(fromLocal.photoPath, "C:\\cache\\joel.jpg", "draftFromChoice: photo");
eq(fromLocal.roleId, "actor", "draftFromChoice: role");
eq(fromLocal.character, "", "draftFromChoice: empty character");

const fromTmdbChoice = draftFromChoice(choices[2], "director");
eq(fromTmdbChoice.personId, null, "draftFromChoice: tmdb has no local id");
eq(fromTmdbChoice.tmdbPersonId, 501, "draftFromChoice: tmdb id");
eq(fromTmdbChoice.photoPath, null, "draftFromChoice: tmdb no local photo");

const fromCreateChoice = draftFromChoice(choices[4], "writer");
eq(fromCreateChoice.personId, null, "draftFromChoice: create has no person id");
eq(fromCreateChoice.tmdbPersonId, null, "draftFromChoice: create has no tmdb id");
eq(fromCreateChoice.name, "joel", "draftFromChoice: create keeps query");

eq(
  isDuplicateCreditDraft([fromLocal], {
    personId: 10,
    tmdbPersonId: 500,
    name: "Different label",
    roleId: "director",
    customJob: "",
  }),
  false,
  "duplicate: same person, different role is fine",
);
eq(
  isDuplicateCreditDraft([fromLocal], {
    personId: 10,
    tmdbPersonId: 500,
    name: "Joel Haver",
    roleId: "actor",
    customJob: "",
  }),
  true,
  "duplicate: same local person + actor",
);
eq(
  isDuplicateCreditDraft([fromTmdbChoice], {
    personId: null,
    tmdbPersonId: 501,
    name: "Anyone",
    roleId: "director",
    customJob: "",
  }),
  true,
  "duplicate: same tmdb id + role",
);
eq(
  isDuplicateCreditDraft([fromCreateChoice], {
    personId: null,
    tmdbPersonId: null,
    name: "JOEL",
    roleId: "writer",
    customJob: "",
  }),
  true,
  "duplicate: new person by case-insensitive name",
);
eq(
  isDuplicateCreditDraft([fromLocal], {
    personId: 999,
    tmdbPersonId: null,
    name: "Joel Haver",
    roleId: "actor",
    customJob: "",
  }),
  false,
  "duplicate: different local ids are distinct even with same name",
);
eq(
  isDuplicateCreditDraft(
    [
      makeCreditDraft({
        personId: 10,
        tmdbPersonId: null,
        name: "Joel",
        photoPath: null,
        roleId: "other",
        customJob: "Gaffer",
        character: "",
      }),
    ],
    {
      personId: 10,
      tmdbPersonId: null,
      name: "Joel",
      roleId: "other",
      customJob: "Best Boy",
    },
  ),
  false,
  "duplicate: other role differs by free job",
);

// ----- TMDB link helpers ----------------------------------------------------
const tmdbA = { tmdb_id: 900, name: "Jane Doe", department: "Directing", profile_url: "https://img/900.jpg" };
const tmdbA2 = { tmdb_id: 901, name: "Jane Doe", department: "Acting", profile_url: null };
const tmdbOther = { tmdb_id: 902, name: "Jane Doe Smith", department: "Acting", profile_url: null };
const tmdbActor = { tmdb_id: 903, name: "Tom Stone", department: "Actor", profile_url: "https://img/903.jpg" };
const tmdbWriter = { tmdb_id: 904, name: "Tom Stone", department: "Writer", profile_url: null };

eq(
  pickAutoTmdbMatch([tmdbA, tmdbOther], "  jane   doe ", "crew"),
  { match: tmdbA, exactCount: 1 },
  "auto-link: single exact name match for crew",
);
eq(
  pickAutoTmdbMatch([tmdbA, tmdbA2], "Jane Doe", "crew"),
  { match: null, exactCount: 2 },
  "auto-link: two exact-name people are ambiguous",
);
eq(
  pickAutoTmdbMatch([tmdbA2, tmdbA], "Jane Doe", "cast"),
  { match: null, exactCount: 2 },
  "auto-link: ambiguous cast stays unlinked",
);
eq(
  pickAutoTmdbMatch([tmdbOther], "Jane Doe", "crew"),
  { match: null, exactCount: 0 },
  "auto-link: partial name does not match",
);
eq(
  pickAutoTmdbMatch([tmdbActor], "Tom Stone", "cast"),
  { match: tmdbActor, exactCount: 1 },
  "auto-link: acting department matches cast",
);
eq(
  pickAutoTmdbMatch([tmdbWriter], "Tom Stone", "cast"),
  { match: null, exactCount: 1 },
  "auto-link: non-acting person is not auto-linked to cast",
);
eq(
  pickAutoTmdbMatch([tmdbWriter, tmdbActor], "Tom Stone", "cast"),
  { match: null, exactCount: 2 },
  "auto-link: two exact-name people stay ambiguous even when one is not acting",
);
eq(
  pickAutoTmdbMatch([tmdbActor, { ...tmdbActor }], "Tom Stone", "cast"),
  { match: tmdbActor, exactCount: 1 },
  "auto-link: repeated tmdb id deduped",
);
eq(
  pickAutoTmdbMatch([tmdbActor], "   ", "cast"),
  { match: null, exactCount: 0 },
  "auto-link: blank name returns nothing",
);

const linked = linkCreditDraftToTmdb(fromCreateChoice, tmdbActor);
eq(
  [linked.tmdbPersonId, linked.name, linked.profileUrl, linked.unlinkTmdb],
  [903, "Tom Stone", "https://img/903.jpg", false],
  "link: adopts TMDB name and portrait",
);
const unlinked = unlinkCreditDraftTmdb(fromTv);
eq(
  [unlinked.tmdbPersonId, unlinked.profileUrl, unlinked.unlinkTmdb, unlinked.name, unlinked.personId],
  [null, null, true, "Joel Haver", 7],
  "unlink: clears tmdb id and portrait, keeps person and name",
);
const relinked = linkCreditDraftToTmdb(unlinked, tmdbA);
eq(
  [relinked.tmdbPersonId, relinked.name, relinked.unlinkTmdb],
  [900, "Jane Doe", false],
  "link: linking again clears the unlink flag",
);

// ----- filtering TMDB rows linked by tmdb id only --------------------------
const onlyTmdbLink = rankPersonChoices(
  [{ id: 1, name: "A", tmdb_person_id: 77, photo_local_path: null }],
  [{ tmdb_id: 77, name: "A TMDB" }, { tmdb_id: 78, name: "B" }],
  "x",
);
eq(
  onlyTmdbLink.map((ch) => ch.name),
  ["A", "B", "x"],
  "rank: linked tmdb id deduped, create appended",
);

console.log(`People helpers: ${passed} checks passed.`);
