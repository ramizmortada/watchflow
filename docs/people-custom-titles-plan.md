# People, custom titles, posters & URL metadata

Status: M5 done (manual fetch from URL, preview only); M6 next

## Goal

Let a custom title exist without TMDB: create it from the Add Titles search
when nothing matches, give it a poster from a URL or an uploaded file, edit its
details and credits, and connect it to the right person - a TMDB person whose
filmography does not include the work (Joel Haver), or a custom person who is
not on TMDB at all. People are modelled generically (people + credits) so
actors, authors or other roles can be surfaced later without another schema
change.

## Decisions

- Table names: `people` and `credits`. Not `artists` - the role lives on the
  credit (`department` + `job`), the entity is a person.
- A person is one row. `tmdb_person_id` is optional and unique. Crediting the
  same person from TMDB-backed and custom titles points at the same row; there
  is no name-slug vs tmdb-id split (the bug in Musubi's `custom_credits`).
- `media_items.director` and `media_items.cast_json` stay and are kept in sync
  from credits. Existing queries, filters, director stats, exports and imports
  keep working unchanged.
- Navigation keeps passing the director/person name string (`onOpenDirector`,
  `directorTarget` in `App.tsx`). The backend resolves `person_id` or a
  normalised exact name to a `people` row first, and only falls back to the
  old TMDB-name lookup when no local row exists. If a linked row matches, the
  filmography is fetched by `tmdb_person_id` (no ambiguous name search).
- Local titles linked to a person are merged into the filmography regardless
  of whether they exist on TMDB. Local short films are not filtered out.
- A person is never auto-linked to a TMDB id by choosing the first search
  result. Linking is an explicit user action. The only automatic link is an
  exact normalised-name match when TMDB itself supplies a person id for a
  credit being written (see `upsert_person_from_tmdb`).
- `media_items.metadata_source` (`'auto' | 'manual'`, default `'auto'`):
  custom titles and user-edited details are `'manual'`, which stops automatic
  enrichment/rematch/backfill from overwriting metadata or credits. Explicit
  Fix Match (which asks before replacing manual edits) and poster changes
  always work.
- Custom titles also set the existing `auto_match_disabled = 1`.
- Metadata from the internet: no IMDb or Letterboxd scraping. A manual
  "Fetch from URL" reads YouTube oEmbed + page data for YouTube URLs and
  standard `og:` / JSON-LD tags for other pages, prefills the edit form as a
  preview, and never writes to the DB itself.
- No new dependencies. No commits or pushes unless asked.
- Custom data is local-first, but the schema keeps sharing open: custom
  titles and people get a stable `uid` (UUID text) and `origin`
  (`'local'`, or a pack id later). Sharing is a manual pack export/import
  (JSON file with title fields, credits keyed by `tmdb_person_id`/`uid`/name
  and poster URL or embedded data). Importing a pack always shows a preview
  ("3 new titles, 1 already in your library") and never auto-merges. No
  hosted catalog or sync server in this plan.

## Data model

```sql
CREATE TABLE IF NOT EXISTS people (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT,                              -- stable UUID (set on insert)
  name TEXT NOT NULL,
  tmdb_person_id INTEGER,
  biography TEXT,
  photo_local_path TEXT,
  origin TEXT NOT NULL DEFAULT 'local',  -- 'local' | pack id (later)
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_people_tmdb
  ON people(tmdb_person_id) WHERE tmdb_person_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_people_name ON people(name COLLATE NOCASE);
CREATE UNIQUE INDEX IF NOT EXISTS idx_people_uid
  ON people(uid) WHERE uid IS NOT NULL;

CREATE TABLE IF NOT EXISTS credits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  media_id INTEGER NOT NULL,
  person_id INTEGER NOT NULL,
  credit_type TEXT NOT NULL,            -- 'cast' | 'crew'
  department TEXT NOT NULL DEFAULT '',  -- 'Directing', 'Writing', 'Acting'
  job TEXT NOT NULL DEFAULT '',         -- 'Director', 'Creator', 'Actor', 'Author'
  character TEXT,
  position INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_credits_media ON credits(media_id);
CREATE INDEX IF NOT EXISTS idx_credits_person ON credits(person_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_credits_unique
  ON credits(media_id, person_id, credit_type, job);
```

`media_items` gains `metadata_source TEXT NOT NULL DEFAULT 'auto'`, `uid
TEXT` (stable UUID, unique when not null) and `origin TEXT NOT NULL DEFAULT
'local'`.

`director` sync rule: names of credits with `job IN ('Director', 'Creator',
'Series Director')` ordered by `position`, joined with `", "`. `cast_json`
sync rule: first 8 `credit_type = 'cast'` names as a JSON array. Both match
what TMDB/Cinemeta currently store, so display does not change.

Deletes are done explicitly in code (delete credits, then person) instead of
relying on `PRAGMA foreign_keys` being on.

## M1 - People & credits foundation

Backend only; no visible UI change.

1. Migration in `src-tauri/src/db/migrations.rs`:
   - Check `sqlite_master` for `people` before creating the tables. If it did
     not exist, create `people` + `credits` + indexes and run the one-time
     backfill in the same step.
   - Add `metadata_source`, `uid` and `origin` via the existing
     PRAGMA-guarded column loop; fill `uid` for existing rows once
     (`randomblob` UUID expression) and add the unique partial index.
   - Backfill, per `media_items` row:
     - split `director` on commas, trim, skip empties;
     - parse `cast_json`; skip malformed JSON without failing the migration;
     - find-or-create each person by normalised name, then insert credits
       (`crew / Directing / Director`, `cast / Acting / Actor`, `position` =
       index). `director` and `cast_json` themselves are not touched.
2. New module `src-tauri/src/db/people.rs` (wired in `db/mod.rs`):
   - `normalize_person_name` (trim, collapse whitespace, lowercase);
   - `find_person_by_name`, `find_or_create_person_by_name`,
     `upsert_person_from_tmdb(tmdb_id, name)` (by tmdb id; else exact-name
     link of an unlinked row; else insert);
   - `replace_media_credits(media_id, inputs)` - replace all credits for an
     item, then `sync_credit_columns(media_id)`;
   - `get_media_credits(media_id)`, `person_library_titles(person_id)`;
   - `get_person`, `update_person`, `link_person(person_id?, name, tmdb_id)`
     (error if the tmdb id is already on a different row),
     `unlink_person_tmdb(person_id)`, `delete_person(person_id)` (only while
     the person has no credits; returns a clear error otherwise);
   - `list_people_with_counts(query, limit)` - local people with library
     credit counts and photo path.
3. Models (`src-tauri/src/models.rs`): `Person`, `PersonSummary`,
   `MediaCredit`, `CreditInput`; `credits` added to the media detail payload;
   `metadata_source` added to `MediaItem` and `DiscoverItem.poster_local_path:
   Option<String>` (serde default). Update `src/types.ts` to match.
4. Automatic credits:
   - `tmdb/shared.rs`: `CastItem` gains `id`, `character`, `order`;
     `CrewItem` gains `id`, `department` (all `Option`, serde default).
   - `tmdb/search.rs` (`apply_tmdb_match`, and the detail path used when
     tracking) and `commands/metadata.rs`: replace credits with crew
     Director/Creator (using TMDB person ids) and all cast members; keep
     `director`/`cast_json` written as today.
   - `metadata/service.rs::apply_detail_to_media_item`: build name-only
     credits from `detail.director` (split on `", "`) and
     `detail.cast_members`; used by Cinemeta and non-TMDB paths.
   - Audit every other writer of `director`/`cast_json` (letterboxd import
     via `import_tracker_item`, folder import, scanner) and write credits
     through one helper, `apply_credits_from_names`.
   - All automatic writes skip items where `metadata_source = 'manual'`.
     `apply_tmdb_match` is explicit and sets `metadata_source = 'auto'`.
5. Commands (`src-tauri/src/commands/people.rs`, registered in `commands/mod.rs`
   and `lib.rs`): `save_media_credits(media_id, credits)`,
   `search_local_people(query, limit)`, `get_person(person_id)`,
   `create_person(name, biography?, tmdb_person_id?)`, `update_person(...)`,
   `link_person(person_id?, name, tmdb_person_id)`,
   `unlink_person_tmdb(person_id)`, `delete_person(person_id)`,
   `list_library_people()`. `get_media_detail` includes `credits`.
6. Tests: new `src-tauri/src/db/tests/people.rs`:
   - backfill splits names, dedupes normalised names, handles empty/malformed
     rows, and does not re-run when the table already exists;
   - `replace_media_credits` syncs `director` (incl. Creator) and first 8
     cast, ordered by position;
   - `upsert_person_from_tmdb` links one same-name unlinked row, never
     duplicates by tmdb id, leaves other same-name rows alone;
   - `link_person` / `unlink_person_tmdb` / conflicting tmdb id error;
   - deleting a credited person is refused; deleting an unused one works.

Done when: existing and fresh DBs migrate cleanly; old `director`/`cast_json`
values are unchanged after migration; `cargo test` (in `src-tauri`) passes;
`npx tsc --noEmit`, `npm run build`, and all current check scripts pass.

## M2 - Person page merges linked library titles (the Joel Haver fix)

Backend:

1. Replace the two filmography paths (`tmdb/people.rs::fetch_person_filmography`
   and `metadata/service.rs::fetch_person_filmography_fallback`) with one
   entry point in `metadata/service.rs`:
   - Input: optional `person_id` or a name. Resolve to a `people` row by id or
     exact normalised name.
   - TMDB part: only when the row has `tmdb_person_id` and TMDB key/proxy is
     active. Fetch by person id (`person/{id}?append_to_response=
     combined_credits`) using the existing mapping/filtering rules. If no row
     exists (a TMDB-only name opened from search), keep the current name
     search path as fallback. No key or TMDB failure does not error: return
     the local part.
   - Local part: every library title credited to the person (any role) mapped
     to `DiscoverItem` with `tmdb_id.unwrap_or(0)`, `imdb_id`,
     `in_library_id = Some(id)`, `on_disk`, tracking fields,
     `poster_local_path`. No short-runtime filter on local titles.
   - Keys: TMDB keys as today; local `directed_keys` for crew credits with
     job Director/Creator/Series Director, `acted_keys` for cast credits,
     using the same `{media_type}-{tmdb_id|imdb_id|id}` key format.
   - Merge: keep TMDB order; local titles that match a TMDB item by id fill
     library state and are not duplicated; append the rest.
   - `TmdbPersonProfile` gains `person_id: Option<i64>`,
     `tmdb_person_id: Option<i64>`, `photo_local_path: Option<String>`. Name,
     bio and photo come from the `people` row when present; filmography/bio
     fill from TMDB when linked.
2. Keep the merge in a pure, unit-testable function
   `merge_person_filmography(tmdb, local, local_keys)`.
3. Command: `get_person_filmography(name: Option<String>, person_id:
   Option<i64>)` in `commands/tmdb.rs`, replacing
   `get_tmdb_person_filmography`; update `api.ts` and every caller
   (`DirectorView.tsx`, `ListDetailView.tsx`, `DirectorsView.tsx`).

Frontend:

4. Rename `DirectorView.tsx` -> `PersonView.tsx` (`PersonView` component).
   Query `["person", "v1", name]` via the new command. Cards use
   `localImageUrl(poster_local_path)` when a local poster exists
   (`mediaFromDiscoverItem` falls back from `poster_url`).
5. Person header:
   - Local row with `tmdb_person_id`: show a small "TMDB linked" badge with an
     Unlink action in the existing menu style.
   - Local row without `tmdb_person_id` (custom person): "Link to TMDB person"
     button opening a modal that reuses `api.searchTmdbPeople`; selecting a
     result calls `api.linkPerson({ personId, tmdbPersonId, name })` and
     invalidates `["person"]` and `["directors"]`-related queries.
   - TMDB-only profile (no local row): unchanged, no link UI.
6. `DirectorsView.tsx` stays the library directory for now (it works off the
   synced `director` column and `directorStats`); its search results still
   open by name. The nav label stays "Directors"; only the detail component
   changes.
7. `MediaDetailView.tsx` / `HeroSection.tsx`: director/cast links still open
   by name (unchanged); person page is the place where linking happens.

Tests: `cargo test` for `merge_person_filmography` (dedupe by Tmdb id,
local-only append, keys, local shorts kept, no-key path). Manual scenario:
link "Joel Haver" to his TMDB person, credit a custom title to him, open his
page -> TMDB credits + custom title; open custom person -> local titles only.

Done when: the scenario above works; `DirectorView` references are gone;
tsc, build, cargo test and all check scripts pass.

## M3 - Custom poster from URL or uploaded image

Backend (`src-tauri/src/tmdb/posters.rs` + two commands in
`commands/tmdb.rs`, registered in `lib.rs`):

1. `store_poster_image(db, cache_dir, media_id, bytes, ext)`:
   - detect type from magic bytes only: JPEG, PNG, WebP, GIF; reject SVG and
     anything else; cap 10 MB;
   - write `cache_dir/posters/media_{id}_{timestamp}.{ext}`;
   - update `media_items.poster_local_path` and `updated_at`;
   - delete the previous file only if it lives in the cache `posters` dir and
     no other `media_items` row references it (same query `folder_icon` uses).
2. `set_media_poster_from_url(media_id, url)`: http/https only, no embedded
   credentials, 15 s timeout, at most 3 redirects, 10 MB read cap.
3. `set_media_poster_from_file(media_id, path)`: read the local image path;
   same checks.
4. No TMDB id required. Works for every media item.
   `set_custom_poster` stays as the TMDB picker path.

Frontend:

5. `api.setMediaPosterFromUrl`, `api.setMediaPosterFromFile`.
6. Extract the poster source UI from `ChangePosterDialog.tsx` into a shared
   `PosterSourceFields` (tabs: TMDB / Image URL / Upload), reused by M4's
   title dialog:
   - TMDB tab only enabled when `tmdb_id` exists (hint text when not);
   - Image URL: input + preview + Apply;
   - Upload: `open()` from `@tauri-apps/plugin-dialog` with image filters,
     then Apply.
7. `ChangePosterDialog.tsx` uses the three tabs and drops the "not matched to
   TMDB yet" block. After any successful change invalidate the existing list
   poster caches plus `["media-list"]`, `["media-detail", id]`, `["person"]`.

Pure helpers to test in `scripts/check-posters.mjs` (URL validation and
extension/content-type mapping). Rust tests for magic-byte detection and the
shared-file guard.

Done when: uploading and URL posters work for a title with `tmdb_id = NULL`
and for a TMDB-matched title; TMDB tab unchanged; no stray deletion of a file
another row still uses.

## M4 - Create custom title from search + Edit details

Backend:

1. `create_custom_title(input) -> i64` (`commands/library.rs` or new
   `commands/people.rs`): title, media_type, year, overview, runtime, genres,
   credits. Inserts `media_items` with `tmdb_id = NULL`, `external_id = NULL`,
   `metadata_source = 'manual'`, `auto_match_disabled = 1`, then
   `replace_media_credits`. Exact duplicate (lower title + type + year) returns
   the existing id instead of creating a second row; a
   `find_duplicate_titles` helper lets the dialog check before submitting.
2. `update_media_details(media_id, input)`: title, original title, year,
   overview, runtime, genres, credits; sets `metadata_source = 'manual'` and
   resyncs credits/columns. Media type is not editable. Does not touch poster
   (M3 commands do that).
3. Enrichment/rematch/backfill skip `'manual'` rows (M1 rule);
   `apply_tmdb_match` from `FixMatchDialog` asks for confirmation when the row
   is manual and sets `metadata_source = 'auto'` on apply.
4. Commands registered in `lib.rs`; wrappers and types in `api.ts` /
   `types.ts`.

Frontend:

5. `TitleDetailsDialog.tsx` (create + edit modes), used from:
   - Add Titles search (`DiscoverView.tsx` and `CommandSearch.tsx`): a
     "Create custom title '<query>'" row is always the last search option
     (and is shown prominently when there are zero results). It opens the
     dialog prefilled with the query and current media type. On create, run
     the same post-add tracking step as adding a search result (track as
     want-to-watch / same default the search add uses) and navigate to the new
     title page.
   - Title page: "Edit details" action (HeroSection action row and
     `MediaContextMenu.tsx`) opens the dialog in edit mode; for unmatched
     items the dialog is reachable from the title page hero as well.
6. `CreditEditor.tsx` inside the dialog:
   - role select: Director, Creator, Writer, Producer, Actor, Composer,
     Other (free job text); department auto-filled from the role, `character`
     for cast;
   - person search combining `api.searchLocalPeople` (shown first, with photo
     or initial) and `api.searchTmdbPeople` (marked "TMDB"), plus a
     "Create '<name>'" row that passes no person id (the backend creates the
     person by name on save);
   - remove and reorder (up/down) credits;
   - pure merge/ranking helper in `src/lib/people.ts` with
     `scripts/check-people.mjs`.
7. Poster line in the dialog reuses `PosterSourceFields`; on create, download
   or store the chosen poster right after the item row exists (URL -> M3 URL
   command, file -> M3 file command, TMDB -> existing set-custom-poster when
   matched).
8. Custom badge: a small "Custom" label on the title page hero and on
   `MediaDetailSkeleton`-independent list cards? Keep it to the title page hero
   + edit dialog note for now, driven by `metadata_source === 'manual'` (not by
   `tmdb_id === null`, since unmatched scanned titles are `'auto'`).
9. Adjust TMDB-only title page areas for `tmdb_id === null`: no TMDB rating
   or TMDB links; episodes tab still empty for custom TV (documented
   limitation).

Done when: searching a nonexistent title offers create -> dialog with poster
(URL/upload), overview and credits (existing TMDB person or new custom
person) -> saves -> title opens with poster and people; adding an entry for it
works; rematch and enrichment leave it untouched; editing an existing title
persists, updates list/summary/person pages (invalidate `["media-list"]`,
`["media-detail", id]`, `["filter-options"]`, `["person"]`, diary/entry
queries that embed title data as existing edit paths do); duplicate check
works; tests pass.

## M5 - Manual fetch from URL (preview only)

Backend (`src-tauri/src/metadata/page.rs`, command
`commands/metadata.rs::fetch_url_metadata(url)`):

1. `fetch_url_metadata(url) -> UrlMetadata { title, description, poster_url,
   release_date, runtime, author_name, source }`. No DB writes.
   - http/https only, 10 s timeout, max 2 MB, HTML only, limited redirects.
   - YouTube hosts (`youtube.com`, `www.youtube.com`, `m.youtube.com`,
     `youtu.be`): oEmbed for title/author/thumbnail, plus page regex for
     `datePublished` and `lengthSeconds` (same approach as Musubi's
     `src/app/api/custom-media/autofill/route.ts`).
   - Other pages: `og:title`, `og:description`, `og:image`, `<title>`,
     `meta name="description"`, then JSON-LD (`Movie`, `TVSeries`,
     `VideoObject`, `Book`: name, description, datePublished, duration,
     image, director/author names).
2. Return only what was found; missing fields stay `None`.

Frontend:

3. "Fetch from URL" row in `TitleDetailsDialog` (create and edit): paste URL,
   click Fetch, show a short summary of fetched fields, then fill only empty
   fields of the form (never overwrite typed values); poster URL goes into the
   Image URL field and is downloaded only on save. Pure helper
   `applyFetchedMetadata(form, fetched)` in `src/lib/titleMetadata.ts` with
   checks in `scripts/check-title-metadata.mjs`.

Done when: a YouTube URL fills title/author/date/poster into a new custom
title; a blog/movie page fills og fields when present; failures show a plain
message and leave the form untouched; nothing is saved without pressing Save.

## M6 - Share packs (later, groundwork in M1)

Manual export/import of custom titles and custom people as a JSON pack:

- Export selected custom titles (and the custom people they credit) with
  their `uid`, fields, credits (person keyed by `tmdb_person_id`, else
  `uid`, else name) and poster (URL or embedded data).
- Import shows a preview first: new titles, already-present titles (match
  by `uid`, then by exact lower title + type + year), new people, and
  TMDB-person links. Nothing is merged or overwritten automatically; the
  user picks what to import.
- Imported rows keep `origin = <pack id>`; local rows stay `'local'`.
  Re-importing the same pack is idempotent by `uid`.
- No hosted catalog, accounts or sync in this milestone.

## Out of scope / later

- Person photo upload (people.photo_local_path is stored, UI only reads it
  when present).
- Merging two existing people rows (linking handles the main duplicate case;
  add a merge action only if duplicates show up in real use).
- Full crew capture beyond Director/Creator + cast; author/actor surfaces in
  the UI; book media type.
- Custom TV episode lists.
- OMDb or any keyed IMDb-data provider; IMDb/Letterboxd scraping.
- Backdrop from URL/upload.

## Verification baseline

- `npx tsc --noEmit`
- `npm run build`
- `cargo test` in `src-tauri`
- all existing `npm run check:*` scripts, plus new
  `check:posters`, `check:people`, `check:title-metadata`
- manual UI pass for anything only clickable: poster tabs, dialog keyboard
  behaviour, person page look.

## Musubi references

- Credit shape and role presets:
  `musubi/convex/schema.ts` (`custom_credits`), `customMedia.ts`
  (`getCreditsByPerson`).
- Person page merging external + custom works:
  `musubi/src/app/person/[id]/page.tsx`, `musubi/src/app/api/people/works/route.ts`.
- YouTube autofill: `musubi/src/app/api/custom-media/autofill/route.ts`,
  `musubi/src/components/media/SubmitCustomMediaForm.tsx`.
- Poster upload flow: `SubmitCustomMediaForm.tsx` (storage upload) and
  `musubi/convex/customMedia.ts` (`resolvePosterUrl`).
