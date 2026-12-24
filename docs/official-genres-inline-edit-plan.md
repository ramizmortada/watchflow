# Official genres & inline title editing

Status: done (manual visual check still needed); M6 share packs next

## Goal

1. Edit a title's details on its own page instead of in a dialog.
2. Use one official genre list for every title, filter and discovery query.

## Decisions

- One official list of 18 genres (the same list as Musubi `MOVIE_GENRES`):
  Action, Adventure, Animation, Comedy, Crime, Documentary, Drama, Family,
  Fantasy, History, Horror, Music, Mystery, Romance, Science Fiction,
  Thriller, War, Western. Always stored as "Science Fiction", never "Sci-Fi".
- No compound TV genres (no Talk, Soap, Kids, News, Reality, TV Movie).
- Normalisation: an exact name/slug/alias map first; otherwise split on `&`,
  `/`, `,`, `" and "` and normalise each part, so "Action & Adventure" becomes
  Action + Adventure, "Sci-Fi & Fantasy" becomes Science Fiction + Fantasy and
  "War & Politics" becomes War. Unknown parts are dropped. Order is kept and
  duplicates removed. Aliases: Sci-Fi, Sci Fi, Science-Fiction, SciFi, SF for
  Science Fiction; Musical for Music.
- SQLite `genres` table (`id, name UNIQUE, slug UNIQUE, sort_order,
  tmdb_movie_id, tmdb_tv_id`) is seeded from `OFFICIAL_GENRES` on every
  startup and non-official rows are removed. `genres_json` columns stay the
  source readers use.
- Startup cleanup rewrites legacy `genres_json` in `media_items`,
  `want_to_download` and `torrent_matches`. It is idempotent.
- Every writer normalises before storing: media details, wishlist, torrent
  matches and the metadata service.
- TMDB lookup maps the official genre to its movie or TV id for discover and
  back to official names for people/credits. Cinemeta fallback names map into
  the same list.
- `TitleDetailsDialog` is create-only now. `TitleDetailsEditor` is rendered by
  `MediaDetailView` in place of `HeroSection` while editing, so the title page
  updates in place.

## Backend

- `src-tauri/src/db/genres.rs` - `OFFICIAL_GENRES`, `canonical_genre`,
  `normalize_genres`, `tmdb_genre_names`, `tmdb_genre_id`,
  `cinemeta_genre_name`, `seed_official_genres`, `migrate_existing_genres`.
- `src-tauri/src/db/migrations.rs` - seeds the table and runs the rewrite on
  startup.
- `src-tauri/src/db/media.rs` - filter options go through the canonical list.
- `src-tauri/src/db/wishlist.rs`, `src-tauri/src/db/torrents.rs`,
  `src-tauri/src/metadata/service.rs` - normalise on write.
- `src-tauri/src/tmdb/discover.rs`, `src-tauri/src/tmdb/people.rs`,
  `src-tauri/src/commands/discover.rs` - use the shared genre maps; old local
  copies removed.
- `src-tauri/src/db/tests/genres.rs` - normalisation, TMDB maps, table
  seed/sync, migration and filter options. Existing people tests updated to
  official names.

## Frontend

- `src/lib/genres.ts` - `OFFICIAL_GENRES`, `normalizeGenreName`,
  `normalizeGenreNames`, `officialGenreOptions`. Mirrors the Rust list;
  `scripts/check-genres.mjs` fails if the two drift apart.
- `src/lib/titleMetadata.ts` - shared `parseOptionalYear` /
  `parseOptionalRuntime`, used by both the create dialog and the inline
  editor.
- `src/components/TitleDetailsDialog.tsx` - create-only: title, type, year,
  overview, runtime, official genre multi-select, credits, Fetch from URL,
  poster. No edit mode.
- `src/components/media-detail/TitleDetailsEditor.tsx` - inline editor:
  Fetch from URL, title, original title, year, runtime, overview, official
  genre multi-select with removable chips, credits, collapsible Change Poster
  (applies immediately) and validation.
- `src/components/MediaDetailView.tsx` - swaps the hero for the editor,
  handles context-menu edit requests, invalidates lists/detail/people after
  save or poster change.
- `src/components/DiscoverView.tsx`, `src/app/appHelpers.ts` - official list
  and saved/migrated genre normalisation.
- `src/App.tsx`, `src/app/AppContextMenu.tsx`, `src/app/AppDialogs.tsx` -
  context-menu "Edit Details" opens the title page in edit mode; old edit
  dialog prop wiring removed.

## Checks

- `npm run check:genres` (71 checks, includes Rust list parity)
- `npm run check:title-metadata` (100 checks)
- all 33 `check:*` scripts, `npx tsc --noEmit`, `npm run build`
- `cargo test` in `src-tauri` (167 passed)

## Manual checks still needed

- Edit Details from the hero and from the right-click menu on the library
  grid; Cancel and Save; confirm the page updates in place.
- Genres in the title editor, filters, Discover and title pages show only the
  18 official names; compound ones are split.
- Fetch from URL inside the editor fills only empty fields and previews the
  poster.
- Change Poster inside the editor applies immediately and the editor stays
  open.
- Create custom title from Add Titles search still works and stores only
  official genres.

## Not in this change

- M6 share packs (export/import of custom titles and lists).
