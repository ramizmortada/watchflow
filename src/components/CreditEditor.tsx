import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowUp,
  Check,
  Link2,
  Loader2,
  Plus,
  Search,
  Unlink,
  User,
  X,
} from "lucide-react";
import { api, localImageUrl } from "@/lib/api";
import { tmdbPeopleQueryKey } from "@/lib/search";
import {
  CREDIT_ROLE_PRESETS,
  draftFromChoice,
  effectiveJob,
  hasExactPersonMatch,
  initials,
  isDuplicateCreditDraft,
  linkCreditDraftToTmdb,
  moveCreditDraft,
  pickAutoTmdbMatch,
  rankPersonChoices,
  removeCreditDraft,
  rolePreset,
  tmdbPersonChoice,
  unlinkCreditDraftTmdb,
  validateCreditDraft,
  type CreditDraft,
  type PersonChoice,
} from "@/lib/people";
import type { TmdbPersonSearchItem } from "@/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover } from "@/components/ui/popover";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";

interface CreditEditorProps {
  drafts: CreditDraft[];
  onChange: (next: CreditDraft[]) => void;
}

const LOCAL_LIMIT = 8;
const TMDB_LIMIT = 8;

type LinkHint =
  | { state: "checking" }
  | { state: "matches"; count: number };

/** Remote TMDB portrait for a person id, fetched once and cached. */
function useTmdbAvatar(tmdbId: number | null, enabled: boolean): string | null {
  const { data } = useQuery({
    queryKey: ["tmdb-person-avatar", tmdbId],
    queryFn: () => api.getTmdbPersonAvatars([tmdbId as number]),
    enabled: enabled && tmdbId != null,
    staleTime: 30 * 60 * 1000,
    retry: false,
  });
  if (tmdbId == null || !data) return null;
  return data[String(tmdbId)] ?? null;
}

function AvatarCircle({
  src,
  name,
  size = "sm",
  fallbackIcon = false,
}: {
  src: string | null;
  name: string;
  size?: "sm" | "md";
  fallbackIcon?: boolean;
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const show = src != null && failedSrc !== src;
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-[hsl(var(--border))] bg-[hsl(var(--accent))] text-[11px] font-medium text-[hsl(var(--muted-foreground))]",
        size === "md" ? "h-9 w-9" : "h-8 w-8",
      )}
    >
      {show && src ? (
        <img
          src={src}
          alt=""
          className="h-full w-full object-cover"
          onError={() => setFailedSrc(src)}
        />
      ) : fallbackIcon ? (
        <Plus className="h-3.5 w-3.5" />
      ) : (
        initials(name)
      )}
    </span>
  );
}

function ChoiceAvatar({ choice }: { choice: PersonChoice }) {
  const localSrc = localImageUrl(choice.photoPath);
  const src = localSrc ?? choice.profileUrl ?? null;
  return (
    <AvatarCircle
      src={src}
      name={choice.name}
      fallbackIcon={choice.source === "create"}
    />
  );
}

function CreditRowAvatar({
  draft,
  linked,
  onLink,
  onUnlink,
  hint,
  onMove,
  onRemove,
  onRoleChange,
  onCharacterChange,
  onCustomJobChange,
  canMoveUp,
  canMoveDown,
}: {
  draft: CreditDraft;
  linked: boolean;
  onLink: (person: Pick<TmdbPersonSearchItem, "tmdb_id" | "name" | "profile_url">) => void;
  onUnlink: () => void;
  hint: LinkHint | undefined;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onMove: (delta: -1 | 1) => void;
  onRemove: () => void;
  onRoleChange: (roleId: string) => void;
  onCharacterChange: (value: string) => void;
  onCustomJobChange: (value: string) => void;
}) {
  const draftPreset = rolePreset(draft.roleId);
  const job = effectiveJob(draft.roleId, draft.customJob);
  const localSrc = localImageUrl(draft.photoPath);
  const needsRemoteAvatar = localSrc == null && linked && draft.profileUrl == null;
  const remoteAvatar = useTmdbAvatar(draft.tmdbPersonId, needsRemoteAvatar);
  const rowAvatarSrc =
    localSrc ?? (linked ? draft.profileUrl ?? remoteAvatar : null);

  return (
    <li className="rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-2.5">
      <div className="flex items-start gap-2.5">
        <AvatarCircle src={rowAvatarSrc} name={draft.name} size="md" />

        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="truncate text-sm font-medium">{draft.name}</span>
            <CreditLinkControl
              draft={draft}
              linked={linked}
              hint={hint}
              onLink={onLink}
              onUnlink={onUnlink}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Select
              size="sm"
              value={draft.roleId}
              onChange={(e) => onRoleChange(e.target.value)}
              className="w-32"
            >
              {CREDIT_ROLE_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </Select>
            {draftPreset.allowsCharacter ? (
              <Input
                value={draft.character}
                onChange={(e) => onCharacterChange(e.target.value)}
                placeholder="Character (optional)"
                className="h-8 min-w-36 flex-1 text-xs"
                autoComplete="off"
              />
            ) : draftPreset.freeJob ? (
              <Input
                value={draft.customJob}
                onChange={(e) => onCustomJobChange(e.target.value)}
                placeholder="Job (e.g. Gaffer)"
                className="h-8 min-w-36 flex-1 text-xs"
                autoComplete="off"
              />
            ) : (
              <span className="text-xs text-[hsl(var(--muted-foreground))]">
                {draftPreset.department} · {job}
              </span>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            title="Move up"
            disabled={!canMoveUp}
            onClick={() => onMove(-1)}
          >
            <ArrowUp className="h-3.5 w-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            title="Move down"
            disabled={!canMoveDown}
            onClick={() => onMove(1)}
          >
            <ArrowDown className="h-3.5 w-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-7 w-7 text-[hsl(var(--muted-foreground))] hover:text-red-400"
            title={`Remove ${draft.name}`}
            onClick={onRemove}
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
    </li>
  );
}

/** Quiet link control + TMDB search popover for one credit row. */
function CreditLinkControl({
  draft,
  linked,
  hint,
  onLink,
  onUnlink,
}: {
  draft: CreditDraft;
  linked: boolean;
  hint: LinkHint | undefined;
  onLink: (person: Pick<TmdbPersonSearchItem, "tmdb_id" | "name" | "profile_url">) => void;
  onUnlink: () => void;
}) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const [query, setQuery] = useState(draft.name);
  const [debounced, setDebounced] = useState(draft.name.trim());

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => setDebounced(query.trim()), 220);
    return () => clearTimeout(timer);
  }, [query, open]);

  const canSearch = open && debounced.length >= 2;
  const results = useQuery({
    queryKey: tmdbPeopleQueryKey(debounced, 1, TMDB_LIMIT),
    queryFn: () => api.searchTmdbPeople(debounced, 1, TMDB_LIMIT),
    enabled: canSearch,
    retry: false,
    staleTime: 5 * 60 * 1000,
  });
  const choices = useMemo(
    () => (results.data?.items ?? []).map(tmdbPersonChoice),
    [results.data],
  );
  const searching =
    canSearch &&
    (results.isFetching || debounced !== query.trim());

  const checking = !linked && hint?.state === "checking";
  const matchCount = !linked && hint?.state === "matches" ? hint.count : 0;
  const label = checking
    ? "Checking TMDB"
    : linked
      ? "TMDB"
      : matchCount > 0
        ? `${matchCount} TMDB ${matchCount === 1 ? "match" : "matches"}`
        : "Link to TMDB";

  function toggleOpen() {
    setOpen((prev) => {
      const next = !prev;
      if (next) {
        setQuery(draft.name);
        setDebounced(draft.name.trim());
      }
      return next;
    });
  }

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        onClick={toggleOpen}
        title={
          linked
            ? "Linked to TMDB. Click to change or remove the match."
            : "Search TMDB to link this person."
        }
        className={cn(
          "-my-0.5 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] transition-colors cursor-pointer hover:bg-[hsl(var(--accent))]/60 hover:text-[hsl(var(--foreground))]",
          linked
            ? "text-[hsl(var(--foreground))]/75"
            : "text-[hsl(var(--muted-foreground))]",
        )}
      >
        {checking ? (
          <Loader2 className="h-3 w-3 animate-spin" />
        ) : (
          <Link2 className="h-3 w-3" />
        )}
        <span>{label}</span>
      </button>

      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={anchorRef}
        width={320}
        align="start"
        ariaLabel={`TMDB link for ${draft.name}`}
      >
        <div className="space-y-2">
          <p className="px-1 text-[11px] font-medium text-[hsl(var(--muted-foreground))]">
            {linked ? "Change TMDB match" : "Link to TMDB"}
          </p>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[hsl(var(--muted-foreground))]" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search TMDB people..."
              className="h-8 pl-8 text-xs"
              autoComplete="off"
              autoFocus
            />
          </div>

          <div className="max-h-56 overflow-y-auto">
            {searching && choices.length === 0 && (
              <div className="flex items-center gap-2 px-2 py-2 text-xs text-[hsl(var(--muted-foreground))]">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Searching people...
              </div>
            )}
            {!searching && debounced.length < 2 && (
              <p className="px-2 py-2 text-xs text-[hsl(var(--muted-foreground))]">
                Type at least two letters to search TMDB.
              </p>
            )}
            {!searching && debounced.length >= 2 && choices.length === 0 && (
              <p className="px-2 py-2 text-xs text-[hsl(var(--muted-foreground))]">
                No TMDB people found.
              </p>
            )}
            {choices.map((choice) => {
              const current =
                linked && choice.tmdbPersonId === draft.tmdbPersonId;
              return (
                <button
                  key={choice.key}
                  type="button"
                  onClick={() => {
                    if (!current && choice.tmdbPersonId != null) {
                      onLink({
                        tmdb_id: choice.tmdbPersonId,
                        name: choice.name,
                        profile_url: choice.profileUrl,
                      });
                    }
                    setOpen(false);
                  }}
                  className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-[hsl(var(--accent))] cursor-pointer"
                >
                  <ChoiceAvatar choice={choice} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">
                      {choice.name}
                    </span>
                    {choice.subtitle && (
                      <span className="block truncate text-[11px] text-[hsl(var(--muted-foreground))]">
                        {choice.subtitle}
                      </span>
                    )}
                  </span>
                  {current && (
                    <Check className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--muted-foreground))]" />
                  )}
                </button>
              );
            })}
          </div>

          {linked && (
            <div className="border-t border-white/10 pt-1.5">
              <button
                type="button"
                onClick={() => {
                  onUnlink();
                  setOpen(false);
                }}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--accent))] hover:text-red-300 cursor-pointer"
              >
                <Unlink className="h-3.5 w-3.5" />
                Remove TMDB link
              </button>
            </div>
          )}
        </div>
      </Popover>
    </>
  );
}

export function CreditEditor({ drafts, onChange }: CreditEditorProps) {
  const listboxId = useId();
  const queryClient = useQueryClient();
  const [roleId, setRoleId] = useState("director");
  const [customJob, setCustomJob] = useState("");
  const [personQuery, setPersonQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [listOpen, setListOpen] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [linkHints, setLinkHints] = useState<Record<string, LinkHint>>({});
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(personQuery.trim()), 180);
    return () => clearTimeout(timer);
  }, [personQuery]);

  function clearHint(key: string) {
    setLinkHints((prev) => {
      if (!(key in prev)) return prev;
      const { [key]: _removed, ...rest } = prev;
      return rest;
    });
  }

  /** Search TMDB by name and link the row when there is one clear match. */
  async function runAutoLink(draft: CreditDraft) {
    const name = draft.name.trim();
    if (!name) return;
    const key = draft.key;
    const creditType = rolePreset(draft.roleId).credit_type;
    setLinkHints((prev) => ({ ...prev, [key]: { state: "checking" } }));
    try {
      const data = await queryClient.fetchQuery({
        queryKey: tmdbPeopleQueryKey(name, 1, TMDB_LIMIT),
        queryFn: () => api.searchTmdbPeople(name, 1, TMDB_LIMIT),
        staleTime: 5 * 60 * 1000,
      });
      const result = pickAutoTmdbMatch(data.items, name, creditType);
      const current = draftsRef.current.find((d) => d.key === key);
      if (!current) {
        clearHint(key);
        return;
      }
      const untouched =
        current.tmdbPersonId == null &&
        !current.unlinkTmdb &&
        current.name === draft.name;
      if (result.match && untouched) {
        const match = result.match;
        const next = draftsRef.current.map((d) =>
          d.key === key ? linkCreditDraftToTmdb(d, match) : d,
        );
        draftsRef.current = next;
        onChangeRef.current(next);
        clearHint(key);
      } else if (result.exactCount > 0 && untouched) {
        setLinkHints((prev) => ({
          ...prev,
          [key]: { state: "matches", count: result.exactCount },
        }));
      } else {
        clearHint(key);
      }
    } catch {
      // No TMDB key or offline: the row simply stays unlinked.
      clearHint(key);
    }
  }

  const trimmedQuery = personQuery.trim();
  const localEnabled = listOpen && trimmedQuery.length >= 1;
  const tmdbEnabled = listOpen && trimmedQuery.length >= 2;

  const localPeople = useQuery({
    queryKey: ["local-people-search", debouncedQuery],
    queryFn: () => api.searchLocalPeople(debouncedQuery, LOCAL_LIMIT),
    enabled: listOpen && debouncedQuery.length >= 1,
    staleTime: 30_000,
  });

  const tmdbPeople = useQuery({
    queryKey: tmdbPeopleQueryKey(debouncedQuery, 1, TMDB_LIMIT),
    queryFn: () => api.searchTmdbPeople(debouncedQuery, 1, TMDB_LIMIT),
    enabled: listOpen && debouncedQuery.length >= 2,
    retry: false,
    staleTime: 5 * 60 * 1000,
  });

  const choices = useMemo(
    () =>
      rankPersonChoices(
        localPeople.data ?? [],
        tmdbPeople.data?.items ?? [],
        debouncedQuery,
      ),
    [localPeople.data, tmdbPeople.data, debouncedQuery],
  );

  const searching =
    trimmedQuery.length > 0 &&
    (localEnabled || tmdbEnabled) &&
    (localPeople.isFetching ||
      tmdbPeople.isFetching ||
      debouncedQuery !== trimmedQuery);

  const preset = rolePreset(roleId);
  const exactMatch = hasExactPersonMatch(choices, debouncedQuery);
  const showList = listOpen && trimmedQuery.length > 0;

  function resetAddRow() {
    setPersonQuery("");
    setDebouncedQuery("");
    setListOpen(false);
    setAddError(null);
  }

  function handlePick(choice: PersonChoice) {
    const sourceQuery = trimmedQuery;
    if (choice.source === "create" && !sourceQuery) return;
    const base = draftFromChoice(
      choice.source === "create"
        ? { ...choice, name: sourceQuery }
        : choice,
      roleId,
    );
    const draft: CreditDraft = {
      ...base,
      customJob: preset.freeJob ? customJob.trim() : "",
      character: "",
    };
    const validation = validateCreditDraft(draft);
    if (validation) {
      setAddError(validation);
      return;
    }
    if (isDuplicateCreditDraft(drafts, draft)) {
      setAddError("That credit is already on the list.");
      return;
    }
    const next = [...drafts, draft];
    // Keep the ref in sync now so a cached auto-link lookup sees the row
    // even before the parent re-renders.
    draftsRef.current = next;
    onChange(next);
    resetAddRow();
    if (preset.freeJob) setCustomJob("");
    if (draft.tmdbPersonId == null) {
      void runAutoLink(draft);
    }
  }

  function handleRoleChange(nextRoleId: string) {
    setRoleId(nextRoleId);
    setAddError(null);
    if (!rolePreset(nextRoleId).freeJob) setCustomJob("");
  }

  function updateDraft(index: number, patch: Partial<CreditDraft>) {
    onChange(
      drafts.map((draft, i) => (i === index ? { ...draft, ...patch } : draft)),
    );
  }

  function handleRowRoleChange(index: number, nextRoleId: string) {
    const nextPreset = rolePreset(nextRoleId);
    updateDraft(index, {
      roleId: nextRoleId,
      customJob: nextPreset.freeJob
        ? drafts[index].customJob || drafts[index].name
        : "",
      character: nextPreset.allowsCharacter ? drafts[index].character : "",
    });
  }

  return (
    <div className="space-y-3">
      {drafts.length > 0 && (
        <ul className="space-y-2">
          {drafts.map((draft, index) => {
            const linked = draft.tmdbPersonId != null && !draft.unlinkTmdb;
            return (
              <CreditRowAvatar
                key={draft.key}
                draft={draft}
                linked={linked}
                hint={linkHints[draft.key]}
                canMoveUp={index > 0}
                canMoveDown={index < drafts.length - 1}
                onMove={(delta) => onChange(moveCreditDraft(drafts, index, delta))}
                onRemove={() => onChange(removeCreditDraft(drafts, index))}
                onRoleChange={(nextRoleId) =>
                  handleRowRoleChange(index, nextRoleId)
                }
                onCharacterChange={(value) =>
                  updateDraft(index, { character: value })
                }
                onCustomJobChange={(value) =>
                  updateDraft(index, { customJob: value })
                }
                onLink={(person) => {
                  updateDraft(index, linkCreditDraftToTmdb(draft, person));
                  clearHint(draft.key);
                }}
                onUnlink={() => {
                  updateDraft(index, unlinkCreditDraftTmdb(draft));
                  clearHint(draft.key);
                }}
              />
            );
          })}
        </ul>
      )}

      {/* Add-credit row */}
      <div className="rounded-lg border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--background))]/60 p-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <Select
            size="sm"
            value={roleId}
            onChange={(e) => handleRoleChange(e.target.value)}
            className="w-32"
          >
            {CREDIT_ROLE_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </Select>
          {preset.freeJob && (
            <Input
              value={customJob}
              onChange={(e) => {
                setCustomJob(e.target.value);
                setAddError(null);
              }}
              placeholder="Job (e.g. Gaffer)"
              className="h-8 w-36 text-xs"
              autoComplete="off"
            />
          )}
          <div className="relative min-w-48 flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[hsl(var(--muted-foreground))]" />
            <Input
              value={personQuery}
              onChange={(e) => {
                setPersonQuery(e.target.value);
                setListOpen(true);
                setAddError(null);
              }}
              onFocus={() => setListOpen(true)}
              onBlur={() => {
                // Let a click on a result register before closing the list.
                setTimeout(() => setListOpen(false), 150);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (choices.length > 0 && trimmedQuery) {
                    handlePick(choices[0]);
                  }
                } else if (e.key === "Escape") {
                  setListOpen(false);
                }
              }}
              placeholder={
                preset.freeJob
                  ? "Search or type a person's name..."
                  : "Search people or type a new name..."
              }
              className="h-8 pl-8 text-xs"
              autoComplete="off"
              role="combobox"
              aria-expanded={showList}
              aria-controls={listboxId}
              aria-autocomplete="list"
            />
          </div>
        </div>

        {addError && (
          <p className="mt-2 text-xs text-amber-400">{addError}</p>
        )}

        {showList && (
          <div
            id={listboxId}
            role="listbox"
            aria-label="Person suggestions"
            className="mt-1.5 max-h-64 overflow-y-auto rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-1 shadow-lg"
          >
            {searching && choices.length === 0 ? (
              <div className="flex items-center gap-2 px-2.5 py-2 text-xs text-[hsl(var(--muted-foreground))]">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Searching people...
              </div>
            ) : null}

            {!searching && choices.length === 0 && (
              <div className="flex items-center gap-2 px-2.5 py-2 text-xs text-[hsl(var(--muted-foreground))]">
                <User className="h-3.5 w-3.5" />
                No people found.
              </div>
            )}

            {choices.map((choice) => {
              const isCreate = choice.source === "create";
              return (
                <button
                  key={choice.key}
                  type="button"
                  role="option"
                  aria-selected={false}
                  // onMouseDown keeps focus on the input so onBlur does not
                  // close the list before the pick runs.
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => handlePick(choice)}
                  className={cn(
                    "flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-[hsl(var(--accent))] cursor-pointer",
                    isCreate &&
                      "border-t border-[hsl(var(--border))] rounded-t-none mt-1 pt-2",
                  )}
                >
                  <ChoiceAvatar choice={choice} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate text-sm font-medium">
                        {isCreate
                          ? `Create '${choice.name}'`
                          : choice.name}
                      </span>
                      {choice.source === "tmdb" && (
                        <Badge variant="secondary" className="shrink-0 text-[10px]">
                          TMDB
                        </Badge>
                      )}
                    </span>
                    {isCreate ? (
                      <span className="block truncate text-[11px] text-[hsl(var(--muted-foreground))]">
                        {exactMatch
                          ? "No match? Add a new local person with this name"
                          : "Add as a new local person"}
                      </span>
                    ) : choice.subtitle ? (
                      <span className="block truncate text-[11px] text-[hsl(var(--muted-foreground))]">
                        {choice.subtitle}
                      </span>
                    ) : null}
                  </span>
                </button>
              );
            })}

            {searching && choices.length > 0 && (
              <div className="flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] text-[hsl(var(--muted-foreground))]">
                <Loader2 className="h-3 w-3 animate-spin" />
                Searching more...
              </div>
            )}
          </div>
        )}

        {!showList && (
          <p className="mt-2 text-[11px] text-[hsl(var(--muted-foreground))]">
            Pick a person from the list to add the credit. Typed names are
            matched on TMDB automatically when there is one clear match; use
            the link control on a row to change or remove the match.
          </p>
        )}
      </div>
    </div>
  );
}
