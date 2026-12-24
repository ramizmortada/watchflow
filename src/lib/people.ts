/**
 * Pure credit/person helpers for the custom-title dialog and credit editor.
 *
 * Self-contained on purpose (no imports, no React, no DOM) so
 * `scripts/check-people.mjs` can load it with
 * `node --experimental-strip-types`.
 */

export type CreditType = "cast" | "crew";

export interface CreditRolePreset {
  id: string;
  label: string;
  credit_type: CreditType;
  department: string;
  job: string;
  /** When true, the job comes from free text instead of the preset. */
  freeJob?: boolean;
  /** Cast roles can carry a character name. */
  allowsCharacter?: boolean;
}

export const CREDIT_ROLE_PRESETS: readonly CreditRolePreset[] = [
  {
    id: "director",
    label: "Director",
    credit_type: "crew",
    department: "Directing",
    job: "Director",
  },
  {
    id: "creator",
    label: "Creator",
    credit_type: "crew",
    department: "Production",
    job: "Creator",
  },
  {
    id: "writer",
    label: "Writer",
    credit_type: "crew",
    department: "Writing",
    job: "Writer",
  },
  {
    id: "producer",
    label: "Producer",
    credit_type: "crew",
    department: "Production",
    job: "Producer",
  },
  {
    id: "actor",
    label: "Actor",
    credit_type: "cast",
    department: "Acting",
    job: "Actor",
    allowsCharacter: true,
  },
  {
    id: "composer",
    label: "Composer",
    credit_type: "crew",
    department: "Sound",
    job: "Composer",
  },
  {
    id: "other",
    label: "Other",
    credit_type: "crew",
    department: "Crew",
    job: "",
    freeJob: true,
  },
];

export const OTHER_ROLE_ID = "other";

export function rolePreset(roleId: string): CreditRolePreset {
  return (
    CREDIT_ROLE_PRESETS.find((p) => p.id === roleId) ??
    CREDIT_ROLE_PRESETS[CREDIT_ROLE_PRESETS.length - 1]
  );
}

export interface CreditLike {
  credit_type: string;
  department?: string | null;
  job?: string | null;
}

/**
 * Pick the editor role for an existing credit. Cast always maps to Actor,
 * crew jobs map to the matching preset, anything else becomes Other with the
 * original job kept as free text.
 */
export function roleForCredit(credit: CreditLike): string {
  if (credit.credit_type === "cast") return "actor";
  const job = (credit.job ?? "").trim().toLowerCase();
  if (!job) return OTHER_ROLE_ID;

  const exact = CREDIT_ROLE_PRESETS.find(
    (p) => !p.freeJob && p.job.toLowerCase() === job,
  );
  if (exact) return exact.id;

  const fuzzy: Array<[string, string[]]> = [
    ["director", ["director"]],
    ["creator", ["creator"]],
    ["writer", ["writer", "screenplay", "written by"]],
    ["producer", ["producer"]],
    ["composer", ["composer", "original music", "music by"]],
  ];
  for (const [roleId, needles] of fuzzy) {
    if (needles.some((needle) => job.includes(needle))) return roleId;
  }
  return OTHER_ROLE_ID;
}

/** Job sent to the backend for a role; Other uses the free-text job. */
export function effectiveJob(roleId: string, customJob = ""): string {
  const preset = rolePreset(roleId);
  if (preset.freeJob) return customJob.trim();
  return preset.job;
}

export interface CreditSourceLike {
  id?: number | null;
  person_id?: number | null;
  person_name?: string | null;
  name?: string | null;
  tmdb_person_id?: number | null;
  photo_local_path?: string | null;
  credit_type: string;
  department?: string | null;
  job?: string | null;
  character?: string | null;
}

export interface CreditDraft {
  key: string;
  /** Local people.id (picked from local search or an existing credit). */
  personId: number | null;
  /** TMDB person id used for the link; applied on save. */
  tmdbPersonId: number | null;
  name: string;
  photoPath: string | null;
  /** Remote TMDB profile image URL shown as the row avatar. */
  profileUrl: string | null;
  /** User removed the TMDB link for this credit; applied on save. */
  unlinkTmdb: boolean;
  roleId: string;
  /** Free-text job used when roleId is "other". */
  customJob: string;
  character: string;
}

let draftKeyCounter = 0;

function nextDraftKey(): string {
  draftKeyCounter += 1;
  return `credit-${Date.now()}-${draftKeyCounter}`;
}

export function makeCreditDraft(
  init: Omit<CreditDraft, "key" | "profileUrl" | "unlinkTmdb"> & {
    key?: string;
    profileUrl?: string | null;
    unlinkTmdb?: boolean;
  },
): CreditDraft {
  return {
    profileUrl: null,
    unlinkTmdb: false,
    ...init,
    key: init.key ?? nextDraftKey(),
  };
}

export function creditDraftFromCredit(
  credit: CreditSourceLike,
  index = 0,
): CreditDraft {
  const roleId = roleForCredit(credit);
  const preset = rolePreset(roleId);
  const rawJob = (credit.job ?? "").trim();
  return {
    key: `existing-${credit.id ?? credit.person_id ?? rawJob}-${index}`,
    personId: credit.person_id ?? null,
    tmdbPersonId: credit.tmdb_person_id ?? null,
    name: (credit.person_name ?? credit.name ?? "").trim(),
    photoPath: credit.photo_local_path ?? null,
    profileUrl: null,
    unlinkTmdb: false,
    roleId,
    customJob: preset.freeJob ? rawJob : "",
    character: credit.character ?? "",
  };
}

export function creditDraftsFromCredits(
  credits: readonly CreditSourceLike[],
): CreditDraft[] {
  return credits.map((credit, index) => creditDraftFromCredit(credit, index));
}

export interface CreditInputLike {
  person_id?: number | null;
  tmdb_person_id?: number | null;
  name?: string | null;
  /** Clear the person's TMDB link on save. */
  unlink_tmdb?: boolean;
  credit_type: CreditType;
  department?: string;
  job: string;
  character?: string | null;
  position?: number | null;
}

export function creditInputFromDraft(
  draft: CreditDraft,
  position = 0,
): CreditInputLike {
  const preset = rolePreset(draft.roleId);
  const input: CreditInputLike = {
    credit_type: preset.credit_type,
    department: preset.department,
    job: effectiveJob(draft.roleId, draft.customJob),
    character:
      preset.allowsCharacter && draft.character.trim()
        ? draft.character.trim()
        : null,
    position,
  };

  const name = draft.name.trim();
  if (draft.personId != null) {
    // Existing local person: the TMDB fields keep or replace its link on save.
    input.person_id = draft.personId;
    input.name = name;
    if (draft.unlinkTmdb) {
      input.unlink_tmdb = true;
    } else if (draft.tmdbPersonId != null) {
      input.tmdb_person_id = draft.tmdbPersonId;
    }
  } else if (draft.tmdbPersonId != null && !draft.unlinkTmdb) {
    input.tmdb_person_id = draft.tmdbPersonId;
    input.name = name;
  } else {
    input.name = name;
  }
  return input;
}

export function creditInputsFromDrafts(
  drafts: readonly CreditDraft[],
): CreditInputLike[] {
  return drafts.map((draft, index) => creditInputFromDraft(draft, index));
}

/** Returns a user-facing error for the first invalid draft, or null. */
export function validateCreditDraft(draft: CreditDraft): string | null {
  if (!draft.name.trim()) return "Choose or create a person for every credit.";
  const preset = rolePreset(draft.roleId);
  if (preset.freeJob && !draft.customJob.trim()) {
    return `Enter a job for "${draft.name.trim()}" (or pick a role).`;
  }
  return null;
}

export function validateCreditDrafts(
  drafts: readonly CreditDraft[],
): string | null {
  for (const draft of drafts) {
    const error = validateCreditDraft(draft);
    if (error) return error;
  }
  return null;
}

export function moveCreditDraft(
  drafts: readonly CreditDraft[],
  index: number,
  delta: -1 | 1,
): CreditDraft[] {
  const target = index + delta;
  if (index < 0 || index >= drafts.length) return [...drafts];
  if (target < 0 || target >= drafts.length) return [...drafts];
  const next = [...drafts];
  const [moved] = next.splice(index, 1);
  next.splice(target, 0, moved);
  return next;
}

export function removeCreditDraft(
  drafts: readonly CreditDraft[],
  index: number,
): CreditDraft[] {
  if (index < 0 || index >= drafts.length) return [...drafts];
  return drafts.filter((_, i) => i !== index);
}

/** Two-letter avatar initials: first letter of the first and last word. */
export function initials(name: string): string {
  const words = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return "?";
  const first = words[0][0] ?? "";
  const last = words.length > 1 ? words[words.length - 1][0] ?? "" : "";
  return `${first}${last}`.toUpperCase() || "?";
}

export interface LocalPersonLike {
  id: number;
  name: string;
  tmdb_person_id?: number | null;
  photo_local_path?: string | null;
  title_count?: number | null;
}

export interface TmdbPersonLike {
  tmdb_id: number;
  name: string;
  department?: string | null;
  profile_url?: string | null;
  known_for?: readonly string[] | null;
}

export interface PersonChoice {
  key: string;
  source: "local" | "tmdb" | "create";
  personId: number | null;
  tmdbPersonId: number | null;
  name: string;
  /** Local photo file path (local rows only). */
  photoPath: string | null;
  /** Remote TMDB profile image URL (TMDB rows only). */
  profileUrl: string | null;
  /** Short hint shown under the name (department, known-for, title count). */
  subtitle: string | null;
}

export function localPersonChoice(person: LocalPersonLike): PersonChoice {
  return {
    key: `local-${person.id}`,
    source: "local",
    personId: person.id,
    tmdbPersonId: person.tmdb_person_id ?? null,
    name: person.name,
    photoPath: person.photo_local_path ?? null,
    profileUrl: null,
    subtitle:
      person.title_count && person.title_count > 0
        ? `${person.title_count} ${person.title_count === 1 ? "title" : "titles"}`
        : null,
  };
}

export function tmdbPersonChoice(person: TmdbPersonLike): PersonChoice {
  const knownFor = (person.known_for ?? []).filter(Boolean).slice(0, 2);
  const subtitleParts = [person.department, knownFor.join(", ")].filter(
    (part): part is string => Boolean(part && part.trim()),
  );
  return {
    key: `tmdb-${person.tmdb_id}`,
    source: "tmdb",
    personId: null,
    tmdbPersonId: person.tmdb_id,
    name: person.name,
    photoPath: null,
    profileUrl: person.profile_url ?? null,
    subtitle: subtitleParts.length > 0 ? subtitleParts.join(" · ") : null,
  };
}

export function createPersonChoice(name: string): PersonChoice {
  const clean = name.trim();
  return {
    key: "create-person",
    source: "create",
    personId: null,
    tmdbPersonId: null,
    name: clean,
    photoPath: null,
    profileUrl: null,
    subtitle: "New local person",
  };
}

/**
 * Merge local people (first, with photos) and TMDB people (marked "TMDB"),
 * dropping TMDB rows already linked to a local person, then append the
 * "Create '<query>'" row. Order inside each source is preserved.
 */
export function rankPersonChoices(
  local: readonly LocalPersonLike[],
  tmdb: readonly TmdbPersonLike[],
  query: string,
): PersonChoice[] {
  const choices: PersonChoice[] = [];
  const seenLocalIds = new Set<number>();
  const linkedTmdbIds = new Set<number>();

  for (const person of local) {
    if (seenLocalIds.has(person.id)) continue;
    seenLocalIds.add(person.id);
    if (person.tmdb_person_id != null) linkedTmdbIds.add(person.tmdb_person_id);
    choices.push(localPersonChoice(person));
  }

  const seenTmdbIds = new Set<number>();
  for (const person of tmdb) {
    if (linkedTmdbIds.has(person.tmdb_id)) continue;
    if (seenTmdbIds.has(person.tmdb_id)) continue;
    seenTmdbIds.add(person.tmdb_id);
    choices.push(tmdbPersonChoice(person));
  }

  const cleanQuery = query.trim();
  if (cleanQuery) {
    choices.push(createPersonChoice(cleanQuery));
  }
  return choices;
}

/** Case-insensitive exact-name check used to label the "Create" row. */
export function hasExactPersonMatch(
  choices: readonly PersonChoice[],
  query: string,
): boolean {
  const clean = query.trim().toLowerCase();
  if (!clean) return false;
  return choices.some(
    (choice) =>
      choice.source !== "create" && choice.name.trim().toLowerCase() === clean,
  );
}

/** Build a draft after picking a person-search row. */
export function draftFromChoice(
  choice: PersonChoice,
  roleId: string,
): CreditDraft {
  return makeCreditDraft({
    personId: choice.personId,
    tmdbPersonId: choice.tmdbPersonId,
    name: choice.name,
    photoPath: choice.photoPath,
    profileUrl: choice.profileUrl,
    unlinkTmdb: false,
    roleId,
    customJob: "",
    character: "",
  });
}

/** Whether the draft already exists in the list (same person + role + job). */
export function isDuplicateCreditDraft(
  drafts: readonly CreditDraft[],
  candidate: Pick<
    CreditDraft,
    "personId" | "tmdbPersonId" | "name" | "roleId" | "customJob"
  >,
): boolean {
  const candidateName = candidate.name.trim().toLowerCase();
  const candidateJob = effectiveJob(candidate.roleId, candidate.customJob);
  const candidateType = rolePreset(candidate.roleId).credit_type;
  return drafts.some((draft) => {
    const sameType = rolePreset(draft.roleId).credit_type === candidateType;
    const sameJob = effectiveJob(draft.roleId, draft.customJob) === candidateJob;
    if (!sameType || !sameJob) return false;
    if (candidate.personId != null && draft.personId != null) {
      return candidate.personId === draft.personId;
    }
    if (candidate.tmdbPersonId != null && draft.tmdbPersonId != null) {
      return candidate.tmdbPersonId === draft.tmdbPersonId;
    }
    return draft.name.trim().toLowerCase() === candidateName;
  });
}

/** Key used to compare person names for TMDB auto-linking. */
export function personNameKey(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

export interface TmdbAutoLinkResult {
  /** The single confident TMDB match, or null when none or ambiguous. */
  match: TmdbPersonLike | null;
  /** Distinct TMDB people whose name equals the query exactly. */
  exactCount: number;
}

/**
 * Pick the TMDB person a typed credit name should link to automatically.
 *
 * Only a single distinct exact-name result counts as confident. Cast roles
 * additionally require the person to be known for acting. Several exact-name
 * people are treated as ambiguous: nothing is picked, the count is returned so
 * the UI can ask.
 */
export function pickAutoTmdbMatch(
  tmdb: readonly TmdbPersonLike[],
  name: string,
  creditType: CreditType,
): TmdbAutoLinkResult {
  const key = personNameKey(name);
  if (!key) return { match: null, exactCount: 0 };
  const seen = new Set<number>();
  const exact: TmdbPersonLike[] = [];
  for (const person of tmdb) {
    if (seen.has(person.tmdb_id)) continue;
    seen.add(person.tmdb_id);
    if (personNameKey(person.name) === key) exact.push(person);
  }
  if (exact.length === 0) return { match: null, exactCount: 0 };
  if (exact.length > 1) return { match: null, exactCount: exact.length };
  const only = exact[0];
  if (creditType === "cast") {
    const dept = (only.department ?? "").trim().toLowerCase();
    const acting =
      dept === "actor" || dept === "acting" || dept === "actress";
    if (!acting) return { match: null, exactCount: 1 };
  }
  return { match: only, exactCount: 1 };
}

/** Link a draft credit to a TMDB person (first link or a corrected match). */
export function linkCreditDraftToTmdb(
  draft: CreditDraft,
  person: Pick<TmdbPersonLike, "tmdb_id" | "name" | "profile_url">,
): CreditDraft {
  return {
    ...draft,
    tmdbPersonId: person.tmdb_id,
    name: person.name.trim() || draft.name,
    profileUrl: person.profile_url ?? null,
    unlinkTmdb: false,
  };
}

/** Remove the TMDB link from a draft credit; the name stays as shown. */
export function unlinkCreditDraftTmdb(draft: CreditDraft): CreditDraft {
  return {
    ...draft,
    tmdbPersonId: null,
    profileUrl: null,
    unlinkTmdb: true,
  };
}
