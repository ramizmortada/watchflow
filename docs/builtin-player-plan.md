# Built-in Player — Implementation Plan

Status: terminology and tracking logic agreed (this document), no code started
Scope: in-app playback, tracking, subtitles, shortcuts and player comfort (milestones M0–M4)
Out of scope for now: skip/intro markers, audio fingerprinting, casting, transcoding, autoplay next episode (placeholder M5)

This plan replaces the "Embedded Media Player" bullet in `OVERVIEW.md` "What's Next". The guiding rules:

1. **Playback is never a status.** Title status, watched records and player state are three different things with different names.
2. **Status changes only when the list of watched things changes** — by you, or when the player completes something you had not watched before.
3. **mpv is the engine, React is the UI.** WebView2 `<video>` cannot play MKV, HEVC, AC3/DTS, multi-audio MKV or PGS subtitles, which is most of a torrent library.

---

## 1. Tracking model and vocabulary

### 1.0 Vocabulary — one meaning per word

| Word | Meaning | Stored in | Written by |
| --- | --- | --- | --- |
| **Status** | Your standing with a title; the badge on cards and the sidebar shelves | `media_items.track_status`, `want_to_watch`, `planned_priority`, `completed_at` | You; or the recompute after a watched record is *newly* added |
| **Watched record** (history) | Fact: this episode / movie file has been watched, and the date it was first watched | `watched_episodes`, `media_files.watched` | You (episode checkmarks, Mark Watched, Mark Season); or playback completion |
| **Resume point** | Where the player was left in one playable (movie or episode) | `playback_progress` (new) | The player only |
| **Home shelf** | A *view* with three sections: **Continue Watching** (paused cards of titles that are not Completed), **Next Episode** (next episode of shows with status Active), **Continue Rewatching** (paused cards of Completed titles) | computed, never stored | — |
| **Next Episode** | A *view*: the next episode of a show, computed from watched records | computed | — |
| **Rewatch** | An additional viewing, recorded by you in the Diary | `entries` (rewatch flag, watch number) | You, via Log / Review |

Language rules:

- "Status", "Active", "Completed", "Planned", "On Hold", "Dropped", "Revisit" refer **only** to the title's status.
- Playback is never called a status. Say "paused at 12:44", "has a resume point", "is in Continue Watching". Player session states (playing, paused, buffering) are transient and never persisted as title state.
- **No label rename.** The status `in_progress` keeps its existing display label **Active**, which is media-agnostic and stays correct when games or books are added. Stored value `in_progress` unchanged.
- **"Up Next" is reserved for the planned priority only** (Up Next / High Priority / Someday). The episode-progression card and shelf section are always called **Next Episode**; it has nothing to do with priority and never changes it.

### 1.1 Status values (storage unchanged)

`none` Untracked · `planned` Want to Watch (+ priority) · `in_progress` Active · `completed` Watched (movies) / Completed (shows) · `on_hold` · `dropped`. `want_to_watch` stays an independent flag: it carries planned priority and creates **Revisit** when combined with `completed`.

### 1.2 Rules

**R1 — Playing never changes status.**
Opening, playing, pausing, seeking, buffering, closing — and finishing a rewatch — never write `track_status`, `want_to_watch`, `planned_priority` or `completed_at`. A Completed movie stays Completed while it is replayed; an On Hold or Dropped title stays as it is; a Planned movie stays Planned until it is finished.

**R2 — Status changes only when watched records change.**
- You mark/unmark an episode or file, or pick a status directly → today's behaviour (recompute or explicit set), with the status-transition side effects in §1.2.1. Picking Completed on a TV show counts as "watched the rest elsewhere" and records the remaining episodes.
- Playback completion of a **previously unwatched** playable adds it to watched records, then runs the same recompute as if you had ticked it manually.
- Playback of an **already-watched** playable changes nothing in tracking (see R5).

**R3 — Completion is the only bridge from the player.**
A playback session completes when duration is known and at least 60 s, and either the engine reaches EOF or the position is in the very end tail — the last minute of the playable (`min(60 s, 10% of duration)`, so 10% for playables only just over 60 s). **Seeking into that tail yourself counts** — deliberately the same result as clicking Mark Watched (people mark things they saw elsewhere), with an Undo toast. Closing earlier (e.g. at 90% or 80%) does not complete. Fires at most once per playback session; Undo disables completion for the rest of that session.

**R4 — Recompute is unchanged.**
Existing `recompute_media_watch_status`: 0 watched → `planned` (if wanted) / `none`; some watched → `in_progress` (Active); all watched → `completed` (and clears `want_to_watch`); `on_hold` / `dropped` are never auto-overwritten. It is called **only when a playable was newly marked watched** — never on rewatch.

**R5 — Completion actions.**
- TV episode: idempotent `mark_episode_watched` (insert `watched_episodes` only if absent, set `media_files.watched = 1`, update `last_watched_season/episode`) → recompute only if newly inserted.
- Movie: `set_file_watched(played file, true)` → recompute only if the file was not watched. If the stream has no indexed file yet, mark the title Watched directly, only if it is not already. Multi-file movies behave exactly like ticking that file in the UI.
- Always: upsert `playback_progress` with `finished_at = now`, `position_ms = 0`.
- Return `{ newly_watched, can_undo }`. **Undo** (8 s toast) only when `newly_watched`: unmark (delete episode row / `watched = 0`), recompute, restore `finished_at = NULL` and the resume position sent by the player. A rewatch changes no tracking, so there is nothing to undo and no Undo is offered.

**R6 — Rewatch.**
Playing a playable that is already watched:
- Status, watched records and `watched_at` are untouched; no Undo.
- The player starts at 0 (not at the old end); the rewatch can pause and resume like any playback, so while paused it appears in the **Continue Rewatching** shelf section when the title is Completed (§1.6), or in Continue Watching when the title has another status.
- Finishing it only stamps `playback_progress` (`finished_at`, `updated_at`) and removes the card from the shelf.
- **No play count in the player v1.** Rewatch counting stays in the Diary (`entries.is_rewatch`, watch number, `rewatches_count`). A per-playable counter can be added later without conflicting with this model.

**R7 — "Active" is not a flag. Why it does not become a second Planned.**
- Planned is orthogonal because intent and outcome differ (Completed + want = Revisit) and *you* decide it.
- Active is not an intent; it is what watched records say: started, not finished. Storing it as an independent flag would add a second source of truth that drifts from the data (flagged Active but nothing being watched; playing but not flagged).
- Completed + "being rewatched" is already expressible without a flag: status stays Completed, the paused rewatch sits in the Continue Rewatching section, and queueing a future rewatch is the existing Revisit.
- If Active were a flag, the Active tab and Continue Watching would disagree by design. Instead: **tab = titles, queue = next press of play** (see §1.6).

### 1.2.1 Status transitions — one helper, fixed side effects

Every change of `track_status` — status menu, bulk actions, command search, the entry composer's existing entry → title sync (`save_entry`), recompute, and playback completion — goes through one backend helper `apply_track_status(conn, media_id, status, opts)`. Side effects live there so no path can forget them.

| Target status | Watched records (ticks) | Bookmarks | Shelf sections |
| --- | --- | --- | --- |
| Active (`in_progress`) | unchanged | unchanged | paused cards in **Continue Watching**; show gets a **Next Episode** card if nothing is paused |
| Completed, **user-initiated** (status menu, bulk, entry with status Completed) | TV: every remaining episode is ticked (rows in `watched_episodes` from the TMDB episode list; `media_files.watched = 1`). Movie: existing rule (`media_files.watched = 1`). | Bookmarks of the episodes just ticked are cleared (nothing left to continue). Other bookmarks stay. | paused cards of this title move to **Continue Rewatching**; no Next Episode |
| Completed, **from recompute** (last unticked episode finished) | unchanged (already complete) | same as above | same as above |
| On Hold / Dropped | unchanged | unchanged | paused cards stay in **Continue Watching** (use X to remove one); no Next Episode |
| Planned / Untracked (`none`) | TV: ticks cleared alongside the existing `media_files.watched = 0` so ticks agree with status (today `watched_episodes` is left behind and the next episode tick flips the show back to Active); movie: existing rule | Bookmarks of episodes just unticked stay as they are | paused cards in **Continue Watching**; Next Episode only when the status is Active |

Notes:

- **"Mark Completed" on a TV show means you watched the rest elsewhere**, so it ticks the missing episodes instead of only changing the badge. Ticks, stats, recompute and Next Episode then all agree. It needs the show's episode list (same TMDB season data the Episodes tab already loads; fetch/cache per title). If the list cannot be loaded, only the status and local files are set (same as today).
- **Undo:** when a user-initiated Completed ticked episodes, the toast offers Undo for 8 s: it deletes exactly the tick rows that call inserted and restores the previous status. Bookmarks of already-ticked episodes (rewatch pauses) were never touched and are simply listed under Continue Rewatching once the title is Completed. Implemented as one `complete_title_manually` command returning `{ added_episodes, previous_status }` and an `undo_manual_completion` counterpart.
- **Entry sync consequence:** because `save_entry` already sets the title's status from the entry's status (and treats a tier with no status as Completed for an Untracked title), a diary entry that completes a TV show goes through the same helper and ticks the remaining episodes too. Deleting an entry still never alters status (existing rule).
- A status change never deletes a bookmark. The only things that remove a bookmark are: finishing that playable, pressing **X** on its shelf card, "Start over" in the player, or the playable being ticked watched.
- **When a playable gets ticked on any path** (player completion, manual tick, mark season, Completed backfill, entry sync), its own bookmark is cleared. A bookmark on a playable that is *already* ticked (a rewatch paused mid-way) is not affected by later status changes.

### 1.3 What "Active" means vs what Continue Watching means

| | Status: Active | View: Continue Watching |
| --- | --- | --- |
| Answers | "Which shows am I in the middle of?" | "What do I press play on now?" |
| Lives in | Sidebar / status filter / card badge | A row on the home view, plus a Next Episode card on show pages |
| Driven by | Watched records (some watched, not all) + manual | Resume points (paused) and Next Episode (next episode) |
| Includes | Shows with ≥ 1 ticked episode and not all ticked; anything you set manually | Paused cards (Continue Watching, or Continue Rewatching when the title is Completed) + Next Episode for Active shows (§1.6) |
| Not affected by | Playing or pausing | A title's status change only moves its paused card between Continue Watching and Continue Rewatching |
| Ends when | All episodes ticked, or you change the status | You finish it, tick it, press X on the card, or pick Start over |

The overlap is intentional: an Active show with episode 4 paused appears in both the status shelf and the home card list. They differ when there is nothing paused — a show you finished last week is still Active, and home shows its Next Episode card.

### 1.4 Next Episode

Not to be confused with the planned priority **Up Next** (`PLANNED_PRIORITY_CONFIG` in `src/lib/mediaStatus.ts`). Next Episode is progression through a show's episodes, is computed from watched records only, and never reads or changes planned priority.

Shown as a **Next Episode** card at the top of a show's episode list, and as a card in the **Next Episode** shelf section on home for shows whose status is Active and that have no paused bookmark. A show with a paused bookmark is represented by that paused card in Continue Watching instead, so the same episode is never offered twice.

**Order:** TMDB seasons ascending (specials/season 0 excluded, same as the episode list), episodes ascending within a season.

**Anchor:** the episode with the latest `watched_at` in `watched_episodes` (ties: the last one in series order). Rewatches do not create watched records, so they never move the anchor.

**Next:**
1. If the show has a paused bookmark → no Next Episode card for that show; the paused card sits in Continue Watching. When that episode finishes it becomes the anchor.
2. Otherwise the first unticked episode *after* the anchor in series order.
3. If none follows (the anchor is the finale or the last episode), the first unticked episode *before* it — gap filling, without looping forever.
4. If every episode is ticked (status Completed) → no Next Episode. Revisit shows get no Next Episode in v1.
5. Only for shows with status Active. On Hold and Dropped shows get no Next Episode; their paused cards still show in Continue Watching. If no episode list is available from TMDB, no Next Episode card.

**Next Episode reads; it never writes.** Completing the suggested episode moves it forward only through the normal completion rule.

### 1.5 Edge cases

| Case | Ticks | Status | Home cards |
| --- | --- | --- | --- |
| Planned movie, paused at 20 min | none | stays Planned | Continue Watching: "Movie · 1:05 left" |
| Planned movie, reaches the end tail / end / seeks into the end tail | ticked (Undo offered) | → Watched | card removed (bookmark cleared) |
| Completed movie replayed to the end | none (already ticked) | stays Completed | no card |
| Completed movie rewatch paused mid-way | none | stays Completed | Continue Rewatching: "Movie · time left" |
| Active show, next unticked episode paused | none | stays Active | Continue Watching: "Continue SxEy · time left"; no Next Episode card for this show |
| Planned/Untracked show, episode 1 completes | ticked | → Active | paused card removed; Next Episode: S1E2 |
| Active show, middle episode (e.g. S3E5) completes | ticked | stays Active | paused card removed; Next Episode: S3E6 (not S1E2) |
| Active show, last unticked episode completes | ticked | → Completed | paused card removed; no Next Episode |
| Completed show, rewatch any episode paused | none | stays Completed | Continue Rewatching: "SxEy · time left"; no Next Episode |
| Active show at S1E8, rewatch of S1E1 paused | none | stays Active | Continue Watching: "S1E1 · time left"; no Next Episode card while it is paused (S1E9 after it finishes; anchor unchanged) |
| Middle episode ticked out of order (S1E1–E3 + S1E8) | added | → Active | Next Episode: S1E9; if E8 was the finale → S1E4 (first gap) |
| Stop at 80% or seek to 85% | none | unchanged | paused card stays |
| On Hold / Dropped show, episode completes | added | unchanged (recompute early-returns) | finished episode's card removed; any paused card stays in Continue Watching; no Next Episode |
| Manual untick of a ticked episode | removed | recomputed: Completed → Active, or all unticked → Planned/Untracked as before | cards unchanged; Next Episode recomputed |
| Active show, S1E5 paused at 12:44, rest watched elsewhere → status **Completed** | remaining episodes ticked, S1E5 included | Completed (recompute agrees) | S1E5 bookmark cleared because it was just ticked; no card; no Next Episode |
| Active show with a paused rewatch on the already-ticked S1E1, anchor S1E5 → **Completed** (E6+ ticked), then back to **Active** | S1E6+ added, then kept | Completed, then Active | S1E1 card moves to Continue Rewatching, then back to Continue Watching; the bookmark is never lost |
| Active show, final unticked episode completes while a rewatch on S1E3 is paused | added | → Completed | S1E3 card moves from Continue Watching to Continue Rewatching; no Next Episode |
| Completed show, rewatch S2E4 paused, then press **X** | none | stays Completed | card removed; bookmark cleared; status and ticks untouched |
| On Hold / Dropped pressed while an episode is paused | none | changes | paused card stays in Continue Watching; no Next Episode |
| Entry with status Completed on a TV show | remaining episodes ticked (same helper) | Completed | same as the status menu row |
| Diary entry with no status, or a review added | none | unchanged | unchanged |
| Stream with no matched title | not tracked | not tracked | no card |

### 1.6 Home shelf: Continue Watching · Next Episode · Continue Rewatching

Three sections, computed on read from bookmarks, ticks, status and the TMDB episode list. Newest activity first, 12 cards per section; a section is hidden when empty.

**Paused card** — one per bookmark (`finished_at IS NULL AND position_ms >= 15_000`, not within the last 60 s). Text: "Movie · 1:05 left" or "S3E5 · 12:44 left". Clicking resumes. **X** on the card removes only the bookmark (the resume point is cleared); ticks and status are untouched. The same thing happens with "Start over" in the player.

**Which section a paused card goes to is decided only by the title's current status:**

| Title status | Paused card sits in | Next Episode card? |
| --- | --- | --- |
| Untracked, Want to Watch, Active, On Hold, Dropped | **Continue Watching** | only when Active and the show has no paused card |
| Completed | **Continue Rewatching** | no |

- **Continue Watching** — paused cards of titles that are not Completed. Clicking resumes the movie or episode.
- **Next Episode** — one card per Active show with no paused card: the next unticked episode from §1.4 ("Next Episode · S3E6"). Clicking plays it, or opens download/search if the file is not local.
- **Continue Rewatching** — paused cards of Completed titles: a movie replaying, or an episode replay from a completed show. Nothing here changes status or ticks; finishing just removes the card.

Rules, short:

- A status change **moves** a paused card between sections; it never hides or deletes it. Changing the status back moves it back.
- A card leaves only when the playable is finished, gets ticked, you press X, or you press Start over.
- When a playable is ticked on any path (player finish, manual tick, Mark season, Completed backfill, entry with status Completed), its own bookmark is cleared. Bookmarks on already-ticked playables (paused rewatches) are never touched.
- Next Episode is offered only while the show is Active. On Hold, Dropped and Completed shows get no Next Episode card; their paused cards still appear as above.

### 1.7 Resume points

On open, start position =

- `0` if no row, or the row has `finished_at`, or `position_ms < 15_000`, or duration is known and `position_ms > duration - 60_000`
- `position_ms` otherwise (auto-resume; "Start over" in the controls menu / `Home` resets the row)

Rewatch start: if `finished_at` is set, start at 0 and clear `finished_at` on the first heartbeat. If the row has `finished_at IS NULL` with a resumable position (a paused rewatch), resume.

Heartbeat: save every 5 s while playing and immediately on pause, seek, track change and close. `watch_seconds` grows only by played time (seek jumps add nothing); it feeds the Stats watch-time total.

### 1.8 Schema

Added idempotently in the same block as the other tables/ALTERs in `db.rs`:

```sql
CREATE TABLE IF NOT EXISTS playback_progress (
  media_item_id   INTEGER NOT NULL,
  season_number   INTEGER NOT NULL DEFAULT 0,
  episode_number  INTEGER NOT NULL DEFAULT 0,
  position_ms     INTEGER NOT NULL DEFAULT 0,
  duration_ms     INTEGER,
  watch_seconds   INTEGER NOT NULL DEFAULT 0,
  finished_at     TEXT,
  updated_at      TEXT NOT NULL,
  PRIMARY KEY (media_item_id, season_number, episode_number)
);
CREATE INDEX IF NOT EXISTS idx_playback_progress_updated ON playback_progress(updated_at DESC);
```

- `season_number = 0 AND episode_number = 0` means a movie.
- Progress is keyed by media identity, not file path, so replaced or renamed files keep their resume point.
- Unmatched streams (no `media_item_id`) are not tracked.

Added in M3 only if subtitle offset persistence needs it:

```sql
CREATE TABLE IF NOT EXISTS subtitle_prefs (
  file_key     TEXT PRIMARY KEY,   -- lowercased file path or stream hash + index
  delay_ms     INTEGER NOT NULL DEFAULT 0,
  sub_track    TEXT,
  audio_track  TEXT
);
```

Global subtitle style, volume, speed and shortcut overrides live in existing settings.

### 1.9 UI surfaces

- **Home shelf** at the top of the home/library view, three sections hidden when empty: **Continue Watching** (paused cards of non-Completed titles), **Next Episode** (next episode of Active shows with no paused card), **Continue Rewatching** (paused cards of Completed titles). Each card has a still, label, progress bar / episode tag, and an **X** button that clears only the bookmark. Clicking resumes or plays.
- **Next Episode card** at the top of a show's episode list; default the season picker to the season of the Next Episode / paused episode when the user has not chosen a season.
- **Play buttons:** "Resume · 12:44 left" when resumable, "Play again" when finished and watched, "Play" otherwise. **Start over** in the player clears the bookmark like X.
- **Episode rows:** small progress bar under a paused/in-progress episode; existing watched checkmark unchanged.
- **Stats:** total watch time uses `watch_seconds` once available.
- No new status filter values; no changes to card status/tier badges. Status labels unchanged (Active stays Active).

### 1.10 Entries (Diary) — what changes and what does not

Entries are your journal of viewings: date, status, tier, review text, rewatch flag, watch number. They are **not** history and **not** the queue.

- **No automatic entries.** Neither completing a playable, nor marking episodes watched, nor changing a status creates an entry. Completion's toast offers Undo and an optional **Log entry** button that opens the existing composer prefilled (today's date, rewatch flag from `check_rewatch_status`, status) — you save it or ignore it.
- **Entries remain the only source for rewatch counts** (`is_rewatch`, suggested watch number, `rewatches_count`). The player does not count rewatches.
- **Existing entry → title sync stays, routed through the shared helper:** `save_entry` still applies the entry's status to the title (and a tier with no status implies Completed for an Untracked title), so a Completed entry on a TV show goes through §1.2.1 — remaining episodes ticked (their bookmarks cleared), paused rewatch cards moved to Continue Rewatching. An entry with no status / none leaves title status, ticks and cards untouched. Deleting an entry never changes status or history.
- **Logging does not touch bookmarks** and an entry never removes or adds a shelf card by itself — only the status change it may cause does (and then cards only move between sections, except bookmarks of episodes that were just ticked).
- After completion, `check_rewatch_status` already reports `is_rewatch = true` for completed titles, so a second viewing's entry is naturally marked as a rewatch.

---

## 2. Engine and architecture

### Decision

- **Engine:** bundled `mpv.exe` sidecar, embedded into a native child window with `--wid=<hwnd>`, controlled through mpv JSON IPC over a named pipe (`--input-ipc-server=\\.\pipe\watchflow-player-<pid>`).
- **UI (agreed):** React inside a dedicated **player window** (`WebviewWindow` label `player`) rendered by the same frontend bundle (`index.html?player=1` → `PlayerWindow`). Separate window keeps z-order, fullscreen and later picture-in-picture simple and leaves the main window's WebView untouched.
- **Embedding layout (settled in A5):** React chrome laid out *around* a non-overlapping native video rectangle on an opaque window (layout B — transparent WebView2 does not composite a child host beneath it; see the A5 layout decision at the end of §3).
- **Fallback when mpv cannot be started:** show an error with "Open in external player" (the existing flow).
- The existing external-player setting stays: Settings → Playback → Player: **Built-in (default once stable)** / detected VLC, mpv, PotPlayer, MPC-HC, MPC-BE / System Default. Until M4 the built-in option is labelled beta.

Why mpv: plays MKV, H.264/HEVC/AV1, AC3/DTS/TrueHD downmix, multiple audio tracks, embedded SRT/ASS/PGS subtitles, chapters; gives subtitle delay, speed with pitch correction, track selection and hardware decoding for free; it is a single portable exe. Cost: `mpv.exe` is ~120 MB unpacked, roughly 35–40 MB added to the compressed installer (bundling agreed) and the binary is GPLv2+ — it runs as a separate process, so the MIT app is unaffected; ship its licence text in the bundle.

### Process and data flow

```
frontend (player window)                     Rust (player.rs)                        mpv.exe
  invoke player_open/player_cmd  ──────────▶  spawn / write IPC command  ──────────▶  named pipe
  listen player://state, :tracks  ◀──────────  throttled state + events  ◀──────────  JSON events/props
  position/size of video region  ──────────▶  SetWindowPos on mpv child HWND
```

- `PlayableSource` (Rust enum, one code path for everything):
  - `Local { path }` → mpv opens the file directly (best seeking, no HTTP hop)
  - `Stream { url, file_path? }` → existing `StreamServer` localhost range URL
  - plus `PlaybackMeta { media_item_id?, season?, episode?, file_id?, title?, episode_title?, poster? }`
- Single frontend entry `src/lib/playback.ts → openInPlayer(source, meta)` used by every existing play/stream call site; it reads the player-mode setting and either opens the built-in window or calls `launch_stream_player`/`play_in_player` unchanged.
- Frontend subscribes to a small external store (`useSyncExternalStore`), no new state library.
- One player window at most; opening another playable reuses the window and mpv process.

### Rust: `src-tauri/src/player.rs`

- `PlayerState` in `AppState`: mpv `Child`, pipe writer, shared snapshot (`position_ms`, `duration_ms`, `paused`, `volume`, `muted`, `speed`, `tracks`, `current_track_ids`, `chapters`, `eof`, `buffering`, `source`), readiness flag.
- Spawn args (starting point, tune in M0):
  `--no-config --no-terminal --idle=yes --force-window=no --keep-open=no --hwdec=auto-safe --vo=gpu --gpu-api=d3d11 --wid=<hwnd> --input-ipc-server=\\.\pipe\watchflow-player-<pid> --no-osc --osd-level=0 --input-default-bindings=no --input-vo-keyboard=no --resume-playback=no --save-position-on-quit=no --sub-auto=no --volume=<setting>`
- Requests: `observe_property` for `time-pos`, `duration`, `pause`, `volume`, `mute`, `speed`, `track-list`, `chapter-list`, `eof-reached`, `paused-for-cache`, `path`.
- Emitted to the player window: `player://state` (throttled to ~4/s, immediate on pause/seek/track change), `player://tracks`, `player://ended`, `player://error`, `player://closed`.
- On Windows, a tiny host child window (`CreateWindowExW` static/custom class, `WS_CHILD | WS_VISIBLE`) is created inside the player window and resized whenever the frontend reports the video rectangle (`player_set_video_rect`). Keep the `windows` crate feature additions (`Win32_UI_WindowsAndMessaging`) local to this module.
- Sidecar lookup order: bundled `mpv.exe` next to the app resources → `mpv.exe` found by `detect_video_players()` → error. Process killed on player window close and app exit.
- Bundling: `scripts/fetch-mpv.mjs` (pinned mpv Windows build version + SHA-256, not committed to git; run by `npm run player:fetch-mpv`, `beforeBuildCommand` or the release workflow) placing `src-tauri/binaries/mpv-x86_64-pc-windows-msvc.exe`; register under `bundle.externalBin`. Add the `player` window label to `capabilities/default.json` permissions.

### Frontend layout

```
src/components/player/
  PlayerWindow.tsx      shell: state store wiring, error/ended states, toasts
  PlayerSurface.tsx     video region: reports rect, click/double-click/drag handling
  ControlsOverlay.tsx   auto-hiding chrome
  SeekBar.tsx           buffered ranges, hover time, chapter ticks
  SubtitleMenu.tsx      tracks, add/search subtitles, delay, style
  AudioMenu.tsx         audio tracks
  PlayerSettingsMenu.tsx speed, aspect, start over, external player fallback
  UnmatchedNotice.tsx   minimal chrome for untracked streams
src/lib/player/
  api.ts                typed invoke/listen wrappers
  store.ts              snapshot store + selectors
  shortcuts.ts          default keymap, matcher, user overrides
  progress.ts           resume decision, heartbeat, completion trigger, undo
src/lib/playback.ts     openInPlayer() — single entry for all play/stream sites
src/components/HomeShelf.tsx
```

`App.tsx` checks the current window label (`getCurrentWebviewWindow().label`) and renders `PlayerWindow` instead of the main app when it is `player`.

### mpv commands used

`loadfile`, `stop`, `set_property pause/volume/mute/speed/sid/aid/sub-delay/sub-visibility/sub-font-size/sub-color/sub-border-size/sub-border-color/sub-back-color/sub-pos/sub-margin-y/sub-ass-override/sub-speed`, `seek` (absolute, absolute-percent, relative), `cycle`, `sub-add`/`sub-remove`, `observe_property`.

---

## 3. Step-by-step build order (one step at a time, test before moving on)

Rules for every step:

- Do **only** that step, then run its **Test gate**. The next step does not start until the gate passes.
- Every gate ends with the baseline checks: `npm run build` (runs `tsc` + Vite) and `cargo check` in `src-tauri`.
- Automated tests are Rust unit/integration tests (`cargo test` in `src-tauri`) for pure logic and DB code. The repo has no frontend test runner and we do not add one for this; UI/video checks are manual and listed explicitly under each gate.
- Steps marked **[you]** need a human at the screen (playing a real video, listening for audio). Everything else I can run myself.

### Phase A — Foundation: mpv + player window (do this first)

**A1 — Fetch and bundle mpv** *(done)*
- `scripts/fetch-mpv.mjs`: pinned shinchiro build (`20261210`, asset `mpv-x86_64-20261210-git-afd386480c.7z`, SHA-256 checked), extracts `mpv.exe` + licence via `tar.exe` into `src-tauri/binaries/mpv-x86_64-pc-windows-msvc.exe`; `npm run player:fetch-mpv`; `binaries/` gitignored; `bundle.externalBin: ["binaries/mpv"]`; mpv licence/notice file shipped.
- **Gate:** delete the binary → `npm run player:fetch-mpv` recreates it → `mpv.exe --version` prints v0.42 → a wrong hash fails the script → `cargo check` still passes.

**A2 — Rust player module + mpv locator** *(done)*
- `src-tauri/src/player.rs`: `resolve_mpv_path` (next to app exe → dev `src-tauri/binaries` → installed mpv → `None`), `mpv_version()` running `--version`, Tauri command `player_probe()` returning `{ path, version }`; pure `build_spawn_args` function; registered in `lib.rs`.
- **Gate:** `cargo test player` covers locator precedence, arg builder, and a real `mpv --version` run; `cargo check`; `player_probe` returns path + version in the running dev app.

**A3 — IPC channel** *(done)*
- Spawn mpv idle with a named pipe (`--input-ipc-server`), connect, send commands, read property-change events into a `PlayerSnapshot`; commands `player_ensure`, `player_command`, `player_get_state`, `player_shutdown`.
- One IPC thread owns the pipe: it writes queued commands, then reads only when `PeekNamedPipe` says bytes are waiting (Windows serialises I/O on a synchronous pipe handle, so a thread blocked in `ReadFile` would also block `WriteFile`). `Cargo.toml` gains the `Win32_System_Pipes` feature.
- **Gate:** `cargo test player` (8 tests) — spawns the bundled mpv idle, sets `volume` to 40, reads the property-change back, checks `pause` and `speed`, shuts down cleanly (no leftover mpv); `npm run build`; `cargo check`.

**A4 — Player window shell** *(done)*
- Dedicated Tauri window label `player` rendered by `src/components/player/PlayerWindow.tsx` (`App.tsx` default export `WindowRouter` checks the window label; `src/lib/player/api.ts` wraps the commands). Commands `player_open_window(title?)` (creates 1120×700 frameless dark window, or focuses the existing one — single instance) and `player_close_window`; capabilities include the `player` label. Closing the player window or closing the main window calls `player::shutdown_session`; main-window `Destroyed` also closes the player window. Trigger for now: Settings → Library & Playback → **Open player window** (beta) — replaced by the real player choice in Phase D.
- Window commands **must be `async fn`**: synchronous Tauri commands run on the UI thread, and building a webview window waits on that same thread — the window then appears but stays blank at `about:blank` and the app deadlocks (found and fixed during the A4 gate). Keep any future window-creation command async.
- Note: with Settings → close-to-tray enabled (and the built-in torrent engine on), the main window's X hides it to the tray instead of destroying it, so the player window stays open. Quitting from the tray exits the process (player included).
- **Verified via WebView2 DevTools protocol:** shell renders (header, title, Close, "No video loaded"); re-opening reuses the window (no second target); `player_close_window` removes the player window; close-to-tray hide leaves both windows alive.
- **Gate [you]:** trigger open from the main app → new Watchflow player window appears with the shell → pressing Play again does not open a second window → closing it returns to the library → closing the main window closes the player too.

**A5 — Video inside the window** *(done — layout B chosen, see bottom of section)*
- Host child HWND (`WatchflowVideoHost`) created inside the player window on the UI thread; mpv started with `--wid=<host hwnd>`; commands `player_attach(rect?)`, `player_set_video_rect(x, y, w, h)`, `player_load(path)`; the frontend reports the stage rect (ResizeObserver + `resize`/`fullscreenchange`, CSS px × `devicePixelRatio`).
- Notes: `attach_session` is serialized by `ATTACH_LOCK` (React StrictMode mounts effects twice in dev — without the lock two hosts/mpv processes raced). The host sits at `HWND_TOP` and is re-raised on every `set_rect` (WebView2 can raise itself); other threads destroy it via `SendMessageW(WM_CLOSE)`; session teardown runs outside the session lock. mpv `seek` targets are in **seconds** (`["seek", 60, "absolute"]` = 1:00).
- **Gate [you]:** a local MKV (HEVC + AC3) plays inside the player window with sound; an MP4 plays; resizing keeps the video fitted; fullscreen works; a DevTools `player_command(["seek", 60, "absolute"])` jumps visibly; closing the window leaves no `mpv.exe`.
- Confirmed manually: files open and play with sound, resizing keeps the video fitted. Fullscreen/minimize/maximize buttons did not exist in the A5 shell and arrive with the A6 controls below.

**A6 — Core controls** *(done)*
- Play/pause, seek bar (click + drag, buffered/time), volume/mute, fullscreen, ±10 s, auto-hiding chrome, buffering indicator, error state with "Open in external player".
- Implementation notes:
  - **No DOM over the video (layout B).** Header (48 px) and footer (64 px) sit above/below the stage. When the chrome auto-hides (3 s into playback, only while playing, loaded, not buffering, not dragging, no error) the header and footer collapse, the stage becomes `inset-0` and the same `player_set_video_rect` report makes the host fill the window (also in fullscreen). Any pointer activity, a pause, EOF, buffering or an error brings the chrome back.
  - **Pointer wake while hidden.** The host covers the webview, so React gets no mouse events over the video. A Rust watcher thread polls the cursor every 50 ms (`GetCursorPos` → `WindowFromPoint` → `GetAncestor(GA_ROOT)` vs the player window) and emits `player://pointer-active` when the cursor moves over the player window; the DOM also calls `wake()` on `pointermove`/`pointerdown` for the strips outside the host. The thread stops with the session.
  - **Panels instead of the host.** Empty state ("Nothing playing yet"), attach failure and the error panel ("This video could not be played", Open another file, Open in external player) are DOM panels, so the host is parked off-screen with `player_set_video_rect(-10, -10, 1, 1)` while one is shown, and re-reported when the stage returns. Loading/buffering/finished are footer text ("Opening…", "Buffering…", "Finished") because the footer is the only visible chrome area.
  - **State.** Snapshot gained `cache_time_ms`, `loaded`, `error`; `load_file` resets per-file state first; mpv events `start-file` / `file-loaded` / `end-file` update loading/error/EOF (`error` → "This file could not be played." and clears path/duration/position; EOF → `eof_reached`, position = duration, and the last known `duration` is kept even though mpv reports `null` when idle). After EOF, Play re-loads the last path. The player window follows `snap.path` so files loaded from outside the window (A7) show up too.
  - **Commands/API.** `player_open_external(file_path)` launches the chosen external player or the Windows default, without touching the DB; `playerCommands` in `src/lib/player/api.ts` wraps pause/seek/volume/mute; new `SeekBar.tsx` (drag + hover preview, buffered + played fill) and `ControlBar.tsx` (footer). Frontend applies optimistic pause/volume/mute/seek updates and holds a seeked position for ~450 ms so the 200 ms poll does not snap the thumb back.
  - **Window buttons.** Header: Open file, Minimize, Maximize/Restore, Close player (in fullscreen the header button becomes Exit fullscreen and the footer toggle also exits).
- **Verified via WebView2 DevTools protocol (dev build, sample 4K 4 s MP4, looping for the auto-hide checks):** empty state and header buttons; load → playing with footer controls; auto-hide after ~3 s (`hidden=1`, stage full-window, header/footer gone) and return on pointer activity, both in windowed and fullscreen; pause/play toggle mpv; seek-bar drag shows the hovered time and releases to the new position while paused; volume to 35, mute/unmute; Back 10 s from 2033 ms → 0; fullscreen 1920×1080 with host `0,48,1920×968`, fullscreen + hidden host `0,0,1920×1080`, exit back to 1120×700; Maximize → 1920×1028 "Restore" → Restore → 1120×700; invalid file → error panel with "Open another file" / "Open in external player", host parked at `398,155 1×1`, loading a valid file recovers; EOF → "0:04 / 0:04 · Finished" and Play replays from the start; the Rust pointer watcher brings the chrome back on a real cursor move over the window and it re-hides ~3 s later.
- **Gate [you]:** each control matches what the video does; pausing shows the chrome and it hides again after ~3 s of playback; moving the mouse brings it back; seeking while paused shows the new frame; volume/mute change what you hear; fullscreen and the header Minimize/Maximize/Close buttons behave; an invalid file shows the error with a working "Open in external player"; a finished video shows "Finished" and Play replays it.

**A7 — Route all playback through the player** *(done)*
- Settings → Playback: Player = Built-in / detected VLC, mpv, PotPlayer, MPC-HC, MPC-BE / System Default (Built-in marked beta). One `src/lib/playback.ts → openInPlayer()` used by every Play/Stream button (title page play + stream, Downloads stream, Add Download dialog Stream Now, context menus). `player_load(Stream url, meta)` reuses the existing stream server URL.
- **Implementation notes:**
  - **Setting.** New `player_mode` (`"builtin"` | `"external"`, default `"external"`, stored under key `player_mode`); `player_path` keeps its meaning for external mode and is only the fallback player in built-in mode. Typing in the path, Browse, or picking a detected player switches the mode back to external. Bogus stored values normalize to `"external"`. The old "Open player window" card is gone.
  - **`openInPlayer(source, meta)`** (`src/lib/playback.ts`) is now the only caller of `play_in_player` / `launch_stream_player`: external mode calls them unchanged (`play_in_player(path)` / `launch_stream_player(url, filePath)`); built-in mode calls `player_open_window(title)` → polls the new `player_is_attached` command every 100 ms (15 s timeout → "did not become ready in time") → `player_load(target, title)` with target = local path or stream URL.
  - **`player_load(path, title?)`** accepts http(s) URLs or existing files (`resolve_load_target`: empty → "No video source was given.", missing → "File not found: …", other schemes rejected). Header title = caller's `title`, else the file name / last URL path segment with query and fragment stripped (`title_for_source`). Snapshot gained `title: Option<String>` (set in `MpvProcess::reset_for_load`, cleared by `snapshot.reset_for_load`); the player header shows `snap.title` then falls back to the file name, and EOF replay re-loads with the kept title.
  - **`player_open_external`** is URL-aware: configured player → detected media players (for http URLs, so a browser doesn't grab them) → `cmd /C start` (Windows default).
  - **Call sites switched:** `App.tsx` quick play; `MediaDetailView.tsx` `handlePlay`, stream-ready poll, direct stream, active-torrent Stream button; `DownloadsView.tsx` stream-ready poll, row Stream button, context-menu Play / Stream. Title-page stream calls pass the title (`title || opt.title` / `streamSession.title`), so the player header shows it.
- **Verified via WebView2 DevTools protocol (dev build, 6 s test MP4 + a localhost Range server):** built-in mode + `openInPlayer` local file opens/attaches the player window in ~300 ms and plays with the supplied title in the header; stream URL plays to EOF, seek to 3.5 s holds and resumes with no buffering, title survives EOF; no-title loads derive `abc123` (query stripped) and `a7-test.mp4`; external mode routes to the old two commands with identical arguments; `player_mode` persists (builtin / external / bogus → external); Settings pills switch mode, update the hint and auto-save; closing the player leaves no `mpv.exe`. `cargo test --lib` 34 passed (incl. `resolve_load_target_accepts_stream_urls_and_existing_files`, `title_for_source_prefers_given_title_then_derives_one`), `cargo check` clean apart from the pre-existing `akwam::pick_best_card` warning, `npm run build` passes.
- **Gate [you]:** with Built-in selected, every Play/Stream entry point opens the built-in player (title page play + stream, Downloads stream, active-torrent Stream, context menus); with an external player selected, the old behaviour is unchanged; an active torrent stream plays, seeks and buffers inside the player.
- Confirmed manually: "It's working."

**A8 — Lifecycle hardening** *(done)*
- Reopening with another file replaces the current video in the same window; window close, main-window close, app exit and crash of mpv are all handled (mpv killed, state cleared, player shows error).
- **Implementation notes:**
  - **Crash detection (`player.rs`).** A session is "crashed" when its mpv process exited without being asked to. `current_snapshot()` checks liveness (reaping the child with `try_wait`) and returns `crashed_snapshot(snapshot)` instead of the last state: `loaded=false`, `paused=true`, `buffering=false`, `cache_time_ms=None`, `eof_reached=false`, `path=None`, `error = Some(CRASH_ERROR)` ("Playback stopped unexpectedly."), keeping `title`/`position`/`duration` for the error panel and header. The dead session stays in the slot until recovery/close; `PlayerSnapshot::default()` is still returned when no session exists at all (after window close).
  - **Recovery (`lib.rs`).** `attach_player_window(app, window, rect)` is the shared helper for `player_attach`, `player_open_window` and `player_load` (uses `PLAYER_VOLUME = 80`). Both `player_open_window` (existing window, `!is_attached()` → attach) and `player_load` (now `async fn`, `app: AppHandle`, `!is_attached()` + player window exists → attach) go through `attach_session`'s slow path, which tears down the dead session (host included) and spawns a fresh host + mpv, so the next load recovers whatever path triggered it (Play from the main window or Open another file in the player). `PLAYER_WINDOW_LOCK` serializes `player_open_window` so rapid Play clicks cannot build two windows with the same label.
  - **Rapid clicks (`playback.ts`).** `openInPlayer` calls are queued through a promise chain (`playbackQueue = result.catch(() => undefined)` keeps it alive after failures), so the open → wait-for-attach → load sequence runs one at a time and the last click wins.
  - **App exit (`lib.rs`).** `run()` now builds the app and runs it with `app.run(|_, event| …)`; `RunEvent::Exit` calls `player::shutdown_session()` as a last-resort cleanup (tray Quit, updater relaunch, last window closed) on top of the existing `CloseRequested` / `Destroyed` handlers.
- **Verified via WebView2 DevTools protocol (dev build, 30 s + 60 s test MP4s):** first load plays (`First Movie`); loading a second file reuses the same window, same mpv PID and same CDP targets; three back-to-back `openInPlayer` calls all fulfil and end on `Rapid 3` with one window and one mpv; killing `mpv.exe` → `player_get_state` from main and player both report `error: "Playback stopped unexpectedly."`, `loaded:false`, `paused:true`, `path:null`, `attached:false`, player DOM shows "This video could not be played / Playback stopped unexpectedly." with the fallback buttons; recovery from the main window (`openInPlayer`) works, killing again and recovering from inside the player window (`playerApi.load`) works, one mpv and two pages each time; closing the player window mid-playback via window close → mpv 0, only the main page, default snapshot (`loaded:false, error:null, attached:false`), reopening from main works; app exit while playing (quitting flag + main window close) → 0 `tauri-app`, 0 `mpv`, 0 `watchflow-player-*` pipes, 0 dev node/cmd left. The tray-Quit path itself (`RunEvent::Exit` without a window close) was not exercised separately because the process plugin has no `allow-exit` permission; it is the same `shutdown_session()` call as the other exit paths. `cargo test --lib -- --test-threads=1` 35 passed (incl. new `crashed_snapshot_reports_an_error_and_clears_the_file_state`), `cargo check` clean apart from the pre-existing `akwam::pick_best_card` warning, `npm run build` passes.
- **Gate [you]:** close the player mid-playback, switch titles three times quickly, kill `mpv.exe` in Task Manager → player recovers/shows error → no zombie `mpv.exe` and no stale pipe after the app exits.
- Confirmed manually: "It's working fine."

### Phase B — Tracking

**B1 — `playback_progress` table + pure logic** *(done)*
- Schema (`playback_progress`, §1.8), commands `get_playback_state`, `save_playback_progress`, `clear_playback_state`; pure functions `resume_position(row, duration)` and `is_completion(position, duration, eof)`.
- **Implementation notes:**
  - **Schema.** `PLAYBACK_PROGRESS_SQL` in `db.rs` (table + `idx_playback_progress_updated`) is executed on every open right after the base schema batch, so existing databases gain it with no separate migration. `media_item_id` has `FOREIGN KEY … ON DELETE CASCADE` like the other child tables, so deleting a title removes its resume point.
  - **Pure logic (`db.rs`).** `resume_position(row: Option<&PlaybackProgress>, duration_ms: Option<i64>) -> i64` returns 0 for no row / `finished_at` set / position below 15 s / position more than 60 s before the end (the duration passed in wins, else the row's `duration_ms`); otherwise the saved position. `is_completion(position_ms: f64, duration_ms: Option<f64>, eof: bool) -> bool` needs a known duration ≥ 60 s and either EOF or a position inside the end tail (`min(COMPLETION_TAIL_MS = 60 s, COMPLETION_TAIL_RATIO = 10% of duration)`). `CompletionTracker::observe(position, duration, eof) -> bool` wraps it so a session reports completion at most once. `is_completion`/`CompletionTracker` are marked `allow(dead_code)` until B3/B4 use them.
  - **Commands.** `get_playback_state(media_item_id, season_number, episode_number, duration_ms?)` returns `PlaybackState { progress: Option<PlaybackProgress>, resume_position_ms }` (row plus the already-reduced start position). `save_playback_progress(media_item_id, season_number, episode_number, position_ms, duration_ms?, watch_seconds)` upserts the row: replaces the position, keeps the old duration when none is sent, **adds** `watch_seconds` (played seconds since the previous save; 0 for pause/seek/close saves) to the row total and clears `finished_at` so the first heartbeat of a rewatch turns a finished row back into a paused bookmark. `clear_playback_state(media_item_id, season_number, episode_number)` deletes the row (X / Start over). Models: `PlaybackProgress`, `PlaybackState` in `models.rs`; all three registered in `invoke_handler`.
  - Movie = season 0 / episode 0; episode rows keyed by `(media_item_id, season_number, episode_number)`.
- **Verified:** `cargo test --lib -- --test-threads=1` 41 passed — new tests `db::tests::resume_position_rules`, `completion_rules`, `completion_tracker_reports_only_once_per_session`, `playback_progress_round_trips_and_accumulates_watch_time`, `playback_progress_heartbeat_clears_finished_and_finished_rows_do_not_resume`, `playback_progress_schema_is_added_to_an_existing_database` (temp DB opened, table dropped, reopened → table + index recreated and usable). `cargo check` clean apart from the pre-existing `akwam::pick_best_card` warning, `npm run build` passes. The running dev app's database now contains `playback_progress` and its index.
- **Gate:** `cargo test` — schema creates on an old DB; resume returns 0 below 15 s / inside last 60 s / after finish / when absent, else the saved position; completion triggers in the end tail (last minute; last 10% for playables just over 60 s) and at EOF, not at 90% of an hour-long file, not under 60 s, once per session.

**B2 — Idempotent episode marking** *(done)*
- Split `toggle_episode_watched` into `mark_episode_watched` (insert only if absent → returns `newly_watched`) and `unmark_episode_watched`; existing UI calls them with identical behaviour. Adding a tick clears that episode's bookmark.
- **Implementation notes:**
  - `db.rs`: `mark_episode_watched(media_item_id, season_number, episode_number, episode_title, runtime) -> Result<bool, String>` checks `EXISTS` first; if the episode is already ticked it returns `false` immediately (no insert, `watched_at`/title/runtime untouched, no bookmark touched, no recompute). A newly added tick inserts the row, sets `media_files.watched = 1` + `last_watched_at` for matching files, updates `last_watched_season/episode`, **deletes the `playback_progress` row keyed `(media_item_id, season_number, episode_number)`**, then recomputes status with the new `watched_at`. `unmark_episode_watched(media_item_id, season_number, episode_number)` deletes the tick (no-op if absent), clears `media_files.watched` for matching files, recomputes without `watched_at`; bookmarks are not touched.
  - `lib.rs`: commands `mark_episode_watched` / `unmark_episode_watched` replace `toggle_episode_watched` and are registered in `invoke_handler`. `api.ts`: `toggleEpisodeWatched` replaced by `markEpisodeWatched` / `unmarkEpisodeWatched`.
  - UI (`MediaDetailView.tsx → handleToggleShowEpisode`): checks `watchedEpSet` first and calls unmark when the episode is ticked, mark otherwise — same visible behaviour as the old toggle.
- **Verified:** `cargo test --lib -- --test-threads=1` 42 passed — new test `db::tests::mark_episode_watched_is_idempotent_and_clears_only_its_bookmark` (first tick adds the row, sets file `watched`, `last_watched_season/episode`, recomputes to Active, clears only that episode's bookmark; second tick returns false, does not duplicate, keeps `watched_at`/title/runtime and leaves a paused-rewatch bookmark on that episode; ticking the last episode completes the show and clears its bookmark; unmark removes tick, clears file flag, recomputes Completed → Active, keeps bookmarks; unmark of an unticked episode is a no-op). `cargo check` clean apart from the pre-existing `akwam::pick_best_card` warning, `npm run build` passes.
- **Gate:** `cargo test` — marking twice does not duplicate, second call returns `newly_watched = false` and does not move `watched_at`; unmark works; manual episode tick UI behaves as before.
- **[you]:** on a TV show page, clicking the eye button on an episode marks it watched, clicking it again unmarks it, and the season "Mark watched / Unmark" buttons and status badge behave as before.
- Confirmed manually: "Confirm. Go on."

**B3 — Status changes: backfill, clear, undo** *(done)*
- `apply_track_status` used by `set_media_status`, recompute and `save_entry`: Completed by the user ticks remaining TV episodes; Planned/Untracked clears `watched_episodes` for TV; finishing a playable's bookmark row whenever it becomes ticked. `complete_title_manually` + `undo_manual_completion` (removes only the rows added, restores previous status). Ticking a playable on any path clears its own bookmark. `complete_playable` / `undo_playback_completion` for the player.
- **Implementation notes:**
  - `db.rs`: `apply_track_status(conn, media_id, &ApplyStatusOptions, now) -> (TrackStatusOutcome, Option<ManualCompletionSnapshot>)` with `TrackStatusSource::{User, Recompute}` and `LastWatchedRule::{Set, Clear, Keep, SetOrKeep}`. User Completed: TV inserts missing rows from `episodes` (`EpisodeSeed`), sets `last_watched_season/episode` to the highest added pair, clears and snapshots only the bookmarks of just-ticked episodes; all `media_files.watched = 1`; `can_undo` is true only when at least one episode was added. Recompute Completed changes no ticks/files. Active/On Hold/Dropped change nothing. `none`/`planned` delete all `watched_episodes` + clear `last_watched_season/episode` (TV) and set all files `watched = 0, last_watched_at = NULL`; bookmarks stay.
  - `Database` keeps `manual_undo: Mutex<HashMap<i64, ManualCompletionSnapshot>>` and `playback_undo: Mutex<HashMap<(i64, i32, i32), PlaybackUndoRecord>>`. `set_media_status(media_id, status, want_override, priority_override, episodes) -> TrackStatusOutcome`; `complete_title_manually(...)` delegates with `"completed"`; `undo_manual_completion(media_id)` restores the snapshot in a transaction (no-op when absent). `set_file_watched`, `mark_season_watched`, `import_watched_episodes` and `mark_episode_watched` insert ticks only when absent, clear only the just-ticked playable's bookmark and recompute only when something was newly ticked; a movie file tick clears the `(0, 0)` bookmark. `save_entry(input, episodes) -> SaveEntryResult { entry_id, outcome }`: no status / `none` leaves status, ticks, files and bookmarks untouched (a tier only applies the tier, except the existing implicit Completed for an Untracked title); otherwise routes through the helper.
  - `complete_playable(media_item_id, season_number, episode_number, episode_title, runtime, file_id, duration_ms) -> PlaybackCompletionOutcome { newly_watched, can_undo }`: TV ticks only if absent (+ file/watch flags, last watched pair) and recomputes only if newly; movie prefers the played file (recompute only when it was unwatched, restoring it on Undo) and with no file marks the title Completed directly (snapshot undo); always stamps `playback_progress` finished at position 0 (`mark_progress_finished`, keeps watch time/duration). `undo_playback_completion(media_item_id, season_number, episode_number, position_ms)` consumes the record, removes the tick / restores the file or title snapshot, turns the finished row back into a paused bookmark at `position_ms` and recomputes when needed.
  - `lib.rs`: `resolve_show_episodes(state, media_id)` loads TMDB seasons/episodes via the existing cache keys (`tmdb:tv_seasons:{id}`, `tmdb:tv_ep:{id}:{season}`, 86_400 s; specials excluded; any failed season → empty list) and returns empty for movies. New/updated commands: async `set_media_status -> TrackStatusOutcome` (seeds only for `"completed"`), async `complete_title_manually`, `undo_manual_completion`, async `save_entry -> SaveEntryResult` (seeds only for an explicit Completed entry or a tier-without-status on an Untracked TV title), `complete_playable`, `undo_playback_completion`; `track_discover_title` passes seeds for Completed. All registered in `invoke_handler`. `import_tracker_item` still uses `apply_imported_tracker_fields` (unchanged).
  - Frontend: `types.ts` + `api.ts` gain `EpisodeSeed`, `AddedEpisode`, `TrackStatusOutcome`, `SaveEntryResult`, `PlaybackCompletionOutcome`; `setMediaStatus` returns the outcome; new `completeTitleManually`, `undoManualCompletion`, `completePlayable`, `undoPlaybackCompletion`; `saveEntry` returns `SaveEntryResult`. `toast.tsx`: `useToast`/`Toast` accept `{ message, actionLabel, onAction, durationMs }` as well as plain strings (existing string call sites and `setToast` unchanged), plus an app-wide `showAppToast` + single `<ToastHost />` mounted in `App.tsx`. Title page `StatusMenu` calls `completeTitleManually` for Completed and shows an 8 s Undo toast when `outcome.can_undo` (Undo → `undoManualCompletion` + refresh); any other status still calls `setMediaStatus`. `EntryComposerDialog` shows the same app-wide Undo toast after a Completed entry and passes the outcome to `onSaved`; `MediaDetailView` keeps its "Entry saved to Diary" toast only when no Undo toast is shown.
- **Verified:** `cargo test --manifest-path src-tauri/Cargo.toml --lib -- --test-threads=1` 52 passed — new tests `user_completed_backfills_tv_episodes_and_undo_restores_previous_state`, `active_on_hold_and_dropped_leave_ticks_files_and_bookmarks_alone`, `untracked_and_planned_clear_tv_ticks_and_files_but_keep_bookmarks`, `completed_by_recompute_keeps_existing_ticks_and_rewatch_bookmarks`, `save_entry_completed_ticks_episodes_and_undo_restores_previous_state`, `save_entry_without_status_changes_nothing_and_tier_on_untracked_completes`, `manual_ticks_clear_only_newly_ticked_bookmarks`, `completed_movie_marks_files_watched_without_undo`, `complete_playable_ticks_new_episode_once_and_undo_restores_bookmark`, `complete_playable_movie_file_and_movie_without_file` (cover every §1.2.1 row plus the R5/R6 playback and undo rules). `cargo check` clean apart from the pre-existing `akwam::pick_best_card` warning; `npm run build` passes. Not yet manually checked in the UI.
- **Gate:** `cargo test` covers each row of the §1.2.1 table on an in-memory DB; manual check: Watching show with missing episodes → Mark Completed → all episodes ticked, toast with Undo → Undo restores exactly the previous state; a Completed diary entry does the same; a diary log without status changes nothing.
- **[you]:** on a TV show page with some episodes ticked, open the status menu → Mark Completed: every remaining episode is ticked, the badge reads Completed, and a toast appears with Undo for ~8 s; press Undo → the show returns to its exact previous status, episodes and watch state (and any paused bookmark that was cleared comes back). Repeat via the entry composer ("Log or Review" with status Completed) → same backfill and Undo. Save a plain log with no status (or status Untracked) → the title's ticks, files and status do not change. A movie marked Completed behaves as before.
- Confirmed manually: "Confirm. Go on."

**B4 - Player writes bookmarks and completes** *(done)*
- Frontend `progress.ts`: start position from `resume_position`, 5 s heartbeat (+ pause/seek/close), `watch_seconds` by played time only, completion trigger → `complete_playable`, Undo toast (8 s) only for newly ticked items, optional "Log entry" button, "Start over" clears the bookmark.
- **Implementation notes:**
  - **Playback context.** `PlaybackMeta { media_item_id, season, episode, file_id, episode_title, runtime }` (`models.rs`, serialized camelCase) travels through `player_load(path, title, meta)` → `MpvProcess::reset_for_load(title, playback)` → `PlayerSnapshot.playback`. The next load clears it; EOF and crashes keep it like `title`. `lib.rs` gains `focus_main_window`. Frontend `player/api.ts` exposes `PlaybackContext` and `playerApi.load(path, title, playback)`; `playback.ts` converts `openInPlayer` meta via `toPlaybackContext` (`null` when there is no `mediaItemId`); `api.ts` gains `getPlaybackState`, `savePlaybackProgress`, `clearPlaybackState`, `focusMainWindow`; `types.ts` gains `PlaybackProgress`/`PlaybackState`.
  - **Metadata wiring.** Title page episode cards pass `ep.season_number/episode_number/name/runtime`; movie files and generic TV files pass `file.season/episode/episode_title` with the item's runtime; movie streams carry the media item with `fileId: null` (TV streams stay untracked); quick play (cards, table, lists) passes `{ libraryId, mediaType }` and `App.handleQuickPlay` resolves the file's id/season/episode from `getMediaDetail(libraryId)`, leaving TV untracked when the file is not found.
  - **Tracker (`src/lib/player/progress.ts`).** `PlaybackTracker` observes every polled snapshot. A session starts when `loaded && path && playback.mediaItemId != null` and ends when the snapshot no longer belongs to it (load reset / error); EOF keeps the session so EOF itself can trigger completion, and a replay starts a fresh session. Session start enqueues `get_playback_state`, seeks to `resume_position_ms` (not treated as a user seek) and starts `lastSavedPosMs` at that position. All DB writes run through one promise chain, so a completion is stored before the next session reads the row. Played time accumulates only while `loaded && !paused && !buffering && !eofReached && !error` (poll delta clamped to 2 s); `watch_seconds` is `floor(unflushedMs / 1000)` with the remainder carried. Saves happen on the 5 s heartbeat, the playing→paused edge, user seeks (`noteSeek`; skipped when the target itself meets completion so the Undo target stays pre-completion), track change (`finishSession`) and close (`flush`). Completion uses the same rule as `is_completion` (duration ≥ 60 s; EOF or position inside the end tail `min(60 s, 10% of duration)`), once per session: captures `restorePos = lastSavedPos > 0 ? min(lastSavedPos, duration − 60 s) : 0` (a user seek that itself meets completion records the pre-seek position as `lastSavedPos` when that position was below the completion tail), flushes the remaining watch time via `save_playback_progress`, calls `complete_playable`, emits `player://library-changed` and shows an 8 s toast ("Marked as watched" with **Undo** only when `can_undo`, plus **Log entry**). Undo calls `undo_playback_completion(..., position_ms: restorePos)` and emits library-changed. Undo only takes tracking back and never moves or reloads the player: it sets `completionDisabled` unconditionally for the session; after EOF (or mpv already idle) the session is discarded (`session = null`) and the player stays in its "Finished" state (the restored bookmark is picked up by the fresh session when the user presses Play); if the video is still loaded, the session stays with completion disabled so the unchanged position cannot re-tick while heartbeats keep playing time and clamp the bookmark to `duration − 60 s`. `completionDisabled` resets on the next session. `startOver()` deletes the row via `clear_playback_state`, emits library-changed and restarts at 0 (reload after EOF, seek + play otherwise).
  - **Player window (`PlayerWindow.tsx`).** Tracker callbacks perform optimistic seek/pause/restart/reload; header gains **Start over** (shown when the loaded/ended source has a media item); header close and `appWindow.onCloseRequested` flush through the tracker (bounded by a 1.5 s timeout so a stalled write can never block closing) and then call `player_close_window`, which now force-destroys the window (`window.destroy()`) instead of emitting a close-requested round-trip; `capabilities/default.json` gains `core:window:allow-destroy` (Tauri's JS `onCloseRequested` wrapper calls `destroy()`, and without the permission the window stayed open with mpv already stopped). Auto-hide is suppressed while a toast is visible. `toast.tsx` gains `actions: { label, onAction }[]` (each action dismisses the toast before running) alongside the existing single action and an `inline` prop (drops the fixed bottom-right positioning). The completion toast floats at the bottom-right (`bottom-1.5 right-3`, z-30, inside the 64 px footer so it never reaches the stage where the native video host sits above the WebView) without resizing the video.
  - **Main window (`App.tsx`).** Listens for `player://library-changed` (invalidates all queries) and `player://log-entry` (loads `getMediaDetail`, sets `logTarget` and opens the existing `EntryComposerDialog`, which prefills today's date, status and the rewatch flag).
- **Verified:** `cargo test --manifest-path src-tauri/Cargo.toml --lib -- --test-threads=1` 52 passed (player tests now cover `playback` cleared by `reset_for_load` and kept by `crashed_snapshot`); `cargo check` clean apart from the pre-existing `akwam::pick_best_card` warning; `npm run build` passes. No frontend test runner, so the tracker was not exercised in the running app here.
- **Gate [you]:** restart the dev app via `run.bat` first (Rust signature changed), choose the built-in player mode in Settings → Playback, then: pause a movie at ~20 min → close → reopen resumes there; seek to 80% and close → no tick; play or seek past 90% of a feature-length file → no tick and no toast until the last minute; seek to the end → tick + Undo toast; Undo only unticks (bookmark restored, player keeps its position, no immediate re-tick); rewatch of a Completed movie → no status change and no Undo; Stats watch time grows only while playing. Also check Start over clears the bookmark, and the toast's Log entry opens the composer prefilled in the main window.

**B5 — Home shelf: three sections + X** *(done)*
- Commands `list_home_shelf` returning `continue_watching`, `next_episode`, `continue_rewatching`; `dismiss_bookmark`; shelf UI at the top of home (sections hidden when empty), card with still/label/progress/X; Play buttons show "Resume · time left" / "Play again" / "Play"; episode rows show a progress bar when paused.
- **Implementation notes:**
  - **Pure logic (`db.rs`).** `is_resumable_position(position_ms, duration_ms)` = position ≥ 15 s and (duration unknown/≤ 0 or position ≤ duration − 60 s). `pick_next_episode(seeds, watched)` (used by B5's Next Episode cards and B6): anchor = ticked episode with the latest `watched_at` (tie → later series order; nothing ticked → first episode), next unticked after the anchor, else the first unticked before it, `None` when everything is ticked or the list is empty. `attach_paused(&conn, items)` attaches to each `MediaItem.paused` its newest resumable bookmark (`finished_at IS NULL`, position ≥ 15 s, not within 60 s of the end) plus the local file path: TV matches `(season, episode)`, movie uses `primary_file_path`. Called in `list_media` and `get_media_detail`.
  - **Shelf queries (`db.rs`).** `list_home_shelf_paused(limit = 12)` returns `(continue_watching, continue_rewatching)` newest activity first (`updated_at DESC`), splitting paused bookmark cards only by `mi.track_status == "completed"` (any other status → Continue Watching), joined to the music-item fields and `media_files` for the local path; stops once both sections hold 12. `list_next_episode_shows()` returns TV shows with `track_status = 'in_progress'`, `tmdb_id NOT NULL` and no resumable bookmark, ordered by `COALESCE(last_watched_at, updated_at, '') DESC`; `next_episode_for_show(media_id, season, episode)` attaches the local file (if any) for the chosen episode. `dismiss_bookmark` is an alias of `clear_playback_state` (deletes only the `playback_progress` row). `list_title_bookmarks(media_item_id)` returns the title's resumable bookmarks newest first.
  - **Commands (`lib.rs`).** Sync `dismiss_bookmark`, `list_title_bookmarks`; async `list_home_shelf`: loads the paused split, then loops `list_next_episode_shows` → `resolve_tmdb_episodes(state, tmdb_id)` (new helper shared with `resolve_show_episodes`, same cache keys `tmdb:tv_seasons:{id}` / `tmdb:tv_ep:{id}:{season}` with 86 400 s TTL, skips `season_number ≤ 0`, returns empty on any failure or empty seasons) → `pick_next_episode` → `next_episode_for_show`, stopping at 12 Next Episode cards (a show whose TMDB list is unavailable simply gets no card). All registered in `invoke_handler`. Models `PausedPlayable`, `ShelfCard`, `NextEpisodeCard`, `HomeShelf`, `ShelfShow` in `models.rs`.
  - **Frontend helpers.** `types.ts` + `api.ts` gain the shelf types and `dismissBookmark`, `listTitleBookmarks`, `listHomeShelf`. `utils.ts` adds `formatTimeLeft`, `timeLeftLabel`, `resumeLabel` ("Resume · 1:05 left"), `episodeTag` ("S03E05" / "Movie" / "Episode"). `playback.ts` adds `libraryPlayTarget(item)` (paused bookmark's local file first, else TV next episode / primary, else movie primary) and `libraryPlayLabel(item)` ("Resume · time left" when a paused file exists, "Play again" when finished and watched, "Play SxEy" for a TV next episode, else "Play"); `MediaCard`, `MediaTable`, `MediaContextMenu` use both for the play button target and tooltip.
  - **Shelf UI (`src/components/HomeShelf.tsx`).** Rendered at the top of the non-empty home view; the old status-based Continue Watching section (and its `continueWatching` memo in `App.tsx`) was removed so the shelf is the only Continue Watching on home. Query key `["media-list", "home-shelf"]` so every existing `["media-list"]` invalidation refreshes it. Three horizontal rows — Continue Watching, Next Episode, Continue Rewatching — each hidden when empty (the whole shelf renders nothing when all are empty). Cards are 16:9 stills (backdrop, else poster, else icon), hover play circle, title + label line (`Movie · 1:05 left`, `S03E05 · 12:44 left`, `Next Episode · S03E06`), a progress bar for paused cards, and an X on paused cards that calls `api.dismissBookmark` then invalidates `["media-list"]` and `["media-detail"]` (only the bookmark is cleared; the toast reports errors). Clicking a card with a local file calls `onQuickPlay(filePath, { libraryId, mediaType })`; without a local file it opens the title page. A show with a paused bookmark is in Continue Watching/Rewatching, not Next Episode, so one show never appears twice.
  - **Title page (`MediaDetailView.tsx`).** Query `["media-detail", effectiveMediaId, "bookmarks"]` (`api.listTitleBookmarks`) keyed under the detail prefix so existing refresh() invalidation covers it. `FileThumbnail` gains `playLabel` (tooltip) and `progressPct` (thin bottom progress bar). Episode file cards and generic file cards pass the episode's bookmark: "Resume · time left" + progress bar when paused, "Play again" when watched, "Play" otherwise.
- **Verified:** `cargo test --manifest-path src-tauri/Cargo.toml --lib -- --test-threads=1` 60 passed — new tests `is_resumable_position_rules`, `pick_next_episode_rules`, `home_shelf_paused_sections_classification_and_ordering`, `home_shelf_paused_caps_each_section_at_twelve`, `dismiss_bookmark_clears_only_the_bookmark`, `list_next_episode_shows_selects_active_unpaused_shows`, `next_episode_for_show_attaches_local_file_and_respects_ticks`, `attach_paused_newest_resumable_bookmark_wins_with_local_file` (cover the §1.6 table: Completed vs non-Completed split, ordering, 12-card cap, X keeps ticks/status, Active-only unpaused shows for Next Episode, pause overrides Next Episode). `cargo check` clean apart from the pre-existing `akwam::pick_best_card` warning; `npm run build` passes. Not yet manually checked in the UI.
- **Gate:** `cargo test` for section classification (table in §1.6: non-Completed → Continue Watching, Completed → Continue Rewatching, cards never dropped by a status change); manual: rewatch paused card moves between sections when the status flips; X and Start over remove only the card; finishing removes the card; deleting a title removes its cards.
- **[you]:** restart the dev app via `run.bat` (new Rust commands). On the home page: pause a movie or episode past 15 s → its card appears in Continue Watching (first if newest) with a progress bar and "time left" label; X removes only the card (tick/status unchanged; play the title again to confirm the bookmark is gone and it starts at 0). Press Start over in the player → the card disappears. Pause a Completed title (Play again) → its card sits in Continue Rewatching; change that title's status from Completed to Active → the card moves to Continue Watching, and back when set Completed again (the card is never dropped by the status change). Finish a paused playable (tick it or let completion fire) → its card disappears. Delete a title with a paused bookmark → its cards disappear. For an Active TV show with no paused bookmark, a Next Episode card appears in the Next Episode section: clicked with the episode on disk it plays; with nothing on disk it opens the title page. Hover Play buttons on home cards/table rows and episode thumbnails: they read `Resume · X left`, `Play again`, `Play SxEy`, or `Play`; a paused episode's thumbnail shows a bottom progress bar. Confirmed manually: "seems to be working fine"; the duplicate legacy Continue Watching section on home was removed afterwards.
- Confirmed manually: "confirmed go on"

**B6 — Next Episode** *(done — confirmed)*
- `get_show_next_episode` implementing §1.4 (anchor = latest ticked, next unticked after it, gap fallback, no card when paused, none for non-Active shows); Next Episode card at the top of the show's episode list; default season picker to the relevant season; card in the shelf's Next Episode section.
- **Implementation notes:**
  - **Eligibility (`db.rs`).** `next_episode_show(media_item_id)` finds the show in `list_next_episode_shows()` — the same rules as the home shelf's Next Episode section: TV, `track_status = 'in_progress'`, `tmdb_id NOT NULL`, and no resumable paused bookmark on any episode. Returns `None` for Completed / On Hold / Dropped / Planned / Untracked shows, movies, shows without a TMDB id, and shows with a paused card (including a paused rewatch of an already-ticked episode). The episode itself is chosen by the existing `next_episode_for_show` → `pick_next_episode` (anchor = latest `watched_at`, tie → later series order; next unticked after the anchor, else first unticked before it for gap filling; nothing ticked → first episode; all ticked → `None`), attaching the local `media_files` row by `(season, episode)` when the episode is on disk. Reads only — never writes ticks, status, bookmarks or planned priority.
  - **Command (`lib.rs`).** Async `get_show_next_episode(media_item_id) -> Option<NextEpisodeCard>`: `next_episode_show` → `resolve_tmdb_episodes(state, tmdb_id)` (same `tmdb:tv_seasons:<id>` / `tmdb:tv_ep:<id>:<season>` cache as the Episodes tab; empty on any failure or empty seasons) → `next_episode_for_show`; empty seeds → `None` (no card when the TMDB episode list is unavailable). Registered in `invoke_handler` after `list_home_shelf`. Reuses the `NextEpisodeCard` model.
  - **Show page (`MediaDetailView.tsx`).** Query `["media-detail", effectiveMediaId, "next-episode"]` (`api.getShowNextEpisode`), enabled only for TV library titles with `track_status === "in_progress"`; keyed under the existing `["media-detail", id]` prefix so refresh, tick/mark-season handlers and player library-changed events refresh it. **Default season:** `currentSeason = activeSeason ?? nextEpisodeSeason ?? seasons[0] ?? 1`, where `nextEpisodeSeason` is the suggested episode's season when it is in `seasons`; picking a season manually (`activeSeason`) still wins and the existing show-change effect resets it. **Card:** at the top of the Episodes tab (above the season tabs) when the query returns a card — 16:9 still (TMDB still for the suggested season if loaded, else backdrop), "Next Episode" badge, `SxxEyy` + episode name, runtime and On disk / Not on disk, and a Play button (plays the local file with full playback metadata: media item, season, episode, file id, episode title, runtime) or a Download button when the episode is not on disk (opens the existing episode download options via `handleJumpToEpisodeDownload`). Clicking the still does the same. No card for non-Active, paused, Completed or TMDB-unavailable shows.
  - `api.ts` gains `getShowNextEpisode`; `types.ts` already had `NextEpisodeCard` from B5. The planned "Up Next" priority (`planned_priority = 'up_next'` / `PLANNED_PRIORITY_CONFIG`) is not read or written anywhere in this flow.
- **Verified:** `cargo test --manifest-path src-tauri/Cargo.toml --lib -- --test-threads=1` 61 passed — new test `db::tests::show_page_next_episode_gates_by_status_pause_and_ticks` (untracked/no TMDB id → none; Active unpaused → first episode with local file; paused bookmark suppresses the card and X restores it; S1E1/S1E3/S2E1 ticked out of order → anchor S2E1 → gap fill S1E2 on disk; paused rewatch of a ticked episode suppresses the card and dismissing it leaves the anchor unchanged; On Hold / Dropped / Completed → none while unpaused; all ticked → none) on top of B5's `pick_next_episode_rules` and `next_episode_for_show_attaches_local_file_and_respects_ticks`. `cargo check` clean apart from the pre-existing `akwam::pick_best_card` warning; `npm run build` passes. Confirmed by user after the manual pass.
- **Follow-up (from OVERVIEW note):** the Next Episode cards now offer two actions — the show-page card has **Play** (or **Download** when off disk) and **Mark as Watched** side by side, with a cleaner layout (emerald episode-code chip, emerald-tinted card, two-line episode overview from TMDB when available); the home-shelf Next Episode card has an eye corner button to mark that episode watched. Both use the existing `mark_episode_watched` / `handleToggleShowEpisode` path and refresh the shelf/show page so the card advances.
- **Gate:** `cargo test` for anchor/order/out-of-order/gap/finale/rewatch cases; manual pass of every §1.5 edge-case row; confirm the planned priority "Up Next" is untouched everywhere.
- **[you]:** restart the dev app via `run.bat` (new Rust command). Open an Active TV show that has no paused bookmark: a Next Episode card sits at the top of the Episodes tab showing the next unticked episode; when the episode is on disk, Play starts it, and the season picker opens on the suggested episode's season (e.g. S3 when the next episode is S3E6). When the episode is not on disk, Download jumps to that episode's download options. Tick that episode (or let the player finish it) → the card advances to the following episode (or disappears when nothing is left); tick episodes out of order (e.g. S1E1–E3 and the finale) → the card offers the next one, or the first gap after a finale. Pause the suggested episode at >15 s → the card disappears while paused (it sits in Continue Watching instead) and returns after Start over / X; pausing a rewatch of an older episode also hides it without moving the anchor. Completed, On Hold, Dropped and Planned/Untracked shows show no card. The "Up Next" planned priority filter/section on home is unchanged.

### Phase C — Subtitles

**C1 — Shared subtitle resolver** *(done)*
- Move subtitle lookup out of `launch_stream_player` into a helper (disk preferred language, SubDL auto-download, cached list); external players keep calling it. New `player_subtitles_for(meta)` command for the player.
- Implementation notes: `resolve_playable_subtitles(db, settings, stream_url, file_path, meta)` in `lib.rs` is the one lookup both flows use: preferred-language file on disk → SubDL auto-download (library context from `meta` first, torrent-match cache from the stream URL second, parsed filename third; `meta.season`/`meta.episode` override the parsed ones) → cached subtitle files next to the video. `launch_stream_player` calls it with no meta and takes the first file, so external players load the same subtitle as before. `PlaybackMeta.file_path` (`filePath` in the player's `PlaybackContext`) carries the torrent's video file for streams so the built-in player can resolve subtitles there too. New `player_subtitles_for(path, meta)` command (wrapper `playerApi.subtitlesFor`) returns the ranked list: preferred / auto-downloaded file first, then other cached files in language-preference order (`subtitles::subtitle_files_for_video` + `subtitles::rank_subtitle_files`, deduped). Wired up in C2 (the player window calls it on every load and `sub-add`s the files).
- **Gate:** `cargo test` — 4 new tests in `subtitles.rs` (ranking/dedupe, language-preference order, unchanged `find_preferred_subtitle_on_disk` behaviour incl. generic-file exclusion); 65 lib tests pass; `npm run build` and `cargo check` pass. **[you]:** restart the dev app (Rust changed); external-player playback still loads the same subtitle. The built-in player does not load subtitles yet (C2).

**C2 — Track menu and cycling** *(done)*
- Subtitle menu listing embedded + external tracks (language, source), click to select, Off; `C` cycles; selected track reflected in the player state.
- Implementation notes:
  - **State (`player.rs`).** `PlayerSnapshot.sid: Option<i64>` mirrors mpv's `sid` (now the 13th observed property; `false`/null → `None` = off), cleared in `reset_for_load` and in `crashed_snapshot`. New test `apply_property_tracks_selected_subtitle`; 66 lib tests pass.
  - **API (`api.ts`).** `MpvTrack` typed track-list entry, `trackList: MpvTrack[]`, `sid: number | null`; `playerCommands.selectSubtitle(id | "no")` → `["set_property", "sid", …]`; `playerCommands.addSubtitle(path, flag, title?)` → `["sub-add", path, flag, title]`.
  - **Helpers (`src/lib/player/tracks.ts`).** `subtitleTracks(trackList)` filters mpv's `track-list` to `type: "sub"` entries: name (external → file/title, embedded → title or language or "Track N"), language (mpv `lang` tag, else guessed from an external file name), format from codec / extension (ASS, SRT, PGS, VobSub, …), detail line "English · ASS · Embedded" / "SRT · External file". `nextSubtitleSid(tracks, current)` cycles `[tracks…, off]` (off → first track, last → off, stale id → first track). `subtitleChoiceLabel` builds the footer notice text.
  - **On load (`PlayerWindow.tsx`).** Once per load (guarded by the loaded path + a generation counter bumped on every unload/`loadPath`, so replays and file switches re-add and an in-flight lookup cannot touch a newer load), `playerApi.subtitlesFor(path, playback)` resolves the C1 list and sends `sub-add` for each file: the first (preferred / auto-downloaded) with `select` so it becomes active, the rest with `auto` (menu only) and the file name as title. Embedded tracks come from mpv itself. Lookup failures are ignored — subtitles never block playback.
  - **`SubtitleMenu.tsx`.** Side panel docked to the right of the stage (initially a full-stage panel that parked the host — changed after C4 feedback, see C4 follow-up): keeps the chrome awake (`!subMenuOpen` in `canAutoHide`) and closes on Esc, on X / CC, or when the file unloads / errors / ends. Rows list embedded + external tracks (name, detail with language/format/source) with a check on the track matching `sid`, plus an Off row; empty state "No subtitle tracks for this video."
  - **`ControlBar.tsx`.** CC button before the volume controls (emerald when a subtitle track is selected, highlighted while the menu is open, `aria-expanded`/`aria-pressed`); new `notice` prop renders the 2.5 s footer text ("Subtitles: English", "Subtitles off", "No subtitles") in place of "Finished".
  - **Keyboard (`PlayerWindow.tsx`).** Window `keydown`: `C` (no Ctrl/Alt/Meta, no auto-repeat, ignored while typing in inputs / textarea / select / contenteditable, only while a file is loaded) cycles to the next choice and sends `set_property sid`; the snapshot `sid` is updated optimistically and confirmed by the next poll. Choosing in the menu closes it; cycling with the menu open updates the check live. Notice calls `wake()` so the chrome shows for it.
- **Gate:** `npm run build`, `cargo check`, 66 lib tests pass. **[you]:** restart the dev app (Rust changed: `sid` observation + C1 command). With an MKV that has embedded ASS and PGS tracks plus an SRT next to the video: the CC button opens the Subtitles menu (video parks while it is open) listing embedded and external tracks with language / format / source; select each track → subtitles switch, the check mark moves and a footer notice appears; `C` cycles through the tracks and then Off; Off hides subtitles; reopening the menu shows the active track; switching files reloads that file's tracks.

**C3 — Add and find subtitles in the player** *(done)*
- Add subtitle file via dialog, drag-and-drop onto the player, and "Find subtitles" using the existing SubDL search/cache for this playable.
- Implementation notes:
  - **Drop target for the video area (`player.rs`).** The video is mpv's own child window (in its own process) inside the `WatchflowVideoHost` child window, so wry's webview drop handler never sees drags over it. `DoDragDrop` resolves the window under the cursor to its nearest window with a registered drop target, walking up the parent chain — so the OLE drop target is registered with `RegisterDragDrop` on the **host window itself** inside `attach_session` (failure ignored — playback still starts; revoked in `HostWindow::destroy`). No extra overlay window is needed or wanted: an earlier `WS_EX_LAYERED` child "drop catcher" failed at startup because `CreateWindowExW` rejects layered child windows on Windows 11 with `ERROR_INVALID_HANDLE` (0x80070006). Clicking the video keeps the pre-C3 behavior (mpv's window receives the click; its own input is disabled via `--input-default-bindings=no`/`--input-vo-keyboard=no`).
  - **OLE drop target (`player.rs`, `mod drop_target`).** `#[implement(IDropTarget)] struct WatchflowDropTarget`. `DragEnter` accepts only `CF_HDROP` data and emits `player://files-drag { active: true }`; `DragOver` reports the effect; `DragLeave` emits `{ active: false }`; `Drop` reads the paths with `DragQueryFileW`, releases the medium, emits `{ active: false }` then `player://files-dropped` (`Vec<String>`) to the `player` window. `Cargo.toml`: windows features `implement`, `Win32_System_Ole`, `Win32_System_SystemServices`, `Win32_System_Com_StructuredStorage`; direct `windows-core = "0.58"` dep (required by the `#[implement]` macro expansion).
  - **Frontend (`PlayerWindow.tsx`).** One `handleDroppedPaths(paths)` entry point for both channels: filters subtitle extensions (`srt, ass, ssa, vtt, sub`); no subtitle → notice "Drop a subtitle file (.srt, .ass, .vtt)"; nothing loaded → "Open a video before adding subtitles"; otherwise each file is `sub-add`ed into the running mpv (first with `select`, rest with `auto`, title = file name), closes the menu and shows "Subtitles: <file>" (or "Could not add the subtitle file"). `addSubtitleFile` first checks mpv's `track-list` for an external subtitle whose `external-filename` matches the path (normalized, case-insensitive) and selects that track instead of `sub-add`ing a duplicate; identical paths dropped in one gesture are also collapsed. "Add file…", dropped files and downloaded results all go through it. Drag state keeps a `{ webview, catcher }` pair so neither channel's `leave` clears the hint while the other still holds the drag; while `dragOver`, the footer notice reads "Drop subtitle file to add it" and chrome auto-hide is suspended. The webview channel (`getCurrentWebview().onDragDropEvent`) covers the header/footer/panels; the catcher channel listens to `player://files-dropped` / `player://files-drag`.
  - **Search path.** `playableSearchPath` = `playback.filePath` (the torrent's local video for streams, from C1) → else the local non-HTTP `snap.path`/`currentPath`; when neither exists (e.g. a direct HTTP stream) "Find subtitles" is disabled with "Subtitle search is not available for this stream." `handleSearchSubtitles(forceRefresh)` calls `api.searchSubtitles({ mediaId, filePath, season, episode, forceRefresh })` (no language → the backend falls back to `settings.subtitle_language`, same as the title page); `handleDownloadSubtitle(option)` calls `api.downloadSubtitle(...)`, `sub-add`s the saved file with `select`, closes the menu, shows "Subtitles: <file>" and emits `player://library-changed`. "Add file…" opens the native dialog filtered to subtitle extensions (starting in the video's folder) and adds the pick the same way.
  - **`SubtitleMenu.tsx`.** Tracks view gains a two-button actions row ("Add file…" / "Find subtitles"); "Find subtitles" opens an in-panel search view (host stays parked) with a back button, Refresh (force refresh, bypasses the cache), loading / error / empty states, and result rows (language, "Best match" badge on the first result, "HI" badge, release name, Download → "Downloading…"). Esc in the search view goes back to the tracks list (capture-phase handler) instead of closing the panel; stale responses are ignored via a generation counter + unmount flag; the footer notes "Powered by SubDL · Languages are configured in Settings".
- **Gate:** `npm run build`, `cargo check`, 66 lib tests pass (the drop target is Windows-only and not unit-tested). **[you]:** restart the dev app (Rust + Cargo changes). With a video playing: drag an SRT onto the video → footer shows "Drop subtitle file to add it" while dragging, and on drop the subtitle appears in the track menu and is selected; drag an SRT over the header/footer → same hint and result; drop a non-subtitle → "Drop a subtitle file (.srt, .ass, .vtt)"; open the CC menu → "Add file…" → pick an SRT → selected + notice; "Find subtitles" → results → Download → the downloaded subtitle plays and appears in the tracks list; switching tracks keeps audio; clicking the video keeps rendering normally and `C` / Esc shortcuts still work; a stream without a local file shows "Find subtitles" disabled with the reason.

**C4 — Subtitle delay** *(done)*
- −/+ 0.1 s and −/+ 1 s, toast, reset, saved in `subtitle_prefs` per playable and restored on reopen.
- Implementation notes:
  - **State (`player.rs`).** `PlayerSnapshot.sub_delay_ms` mirrors mpv's `sub-delay` (now the 14th observed property; mpv reports seconds, the snapshot stores milliseconds). Cleared in `reset_for_load` and on `start-file` (mpv resets the property for every new file). New test `apply_property_sub_delay_in_milliseconds`.
  - **Storage (`db.rs`).** `SUBTITLE_PREFS_SQL` creates `subtitle_prefs (file_key TEXT PRIMARY KEY, delay_ms INTEGER NOT NULL DEFAULT 0, sub_track TEXT, audio_track TEXT)` — `sub_track` / `audio_track` stay for later track memory (D4); added on every open like `playback_progress`. `get_subtitle_delay_ms` (0 default, clamped on read) and `set_subtitle_delay_ms` (upsert, clamped to ±`SUBTITLE_DELAY_MAX_MS` = 60 s; resetting to 0 keeps the row so future track prefs survive). Tests: `subtitle_prefs_schema_is_added_to_an_existing_database`, `subtitle_delay_round_trips_is_per_playable_and_clamps`.
  - **Per-playable key (`player.rs`).** `playable_file_key(path, meta)`: local file → normalized lowercased path (`/` → `\`, no trailing slash); torrent stream with `meta.file_path` → the key of that local video file (so a changing stream port never loses the delay); stream without a local file → the stream URL's last path segment lowercased (query/fragment stripped; URL with no path → `None`). Test `playable_file_key_is_stable_across_path_spellings_and_stream_kinds`. Commands `player_subtitle_delay_get(path, meta)` / `player_subtitle_delay_set(path, meta, delay_ms)` in `lib.rs`.
  - **Frontend (`api.ts`, `PlayerWindow.tsx`).** `PlayerSnapshot.subDelayMs`, `playerApi.subtitleDelayGet/Set`, `playerCommands.setSubDelay(seconds)` → `["set_property", "sub-delay", seconds]`. On every load (once per loaded path, generation-guarded like the C1 lookup) the saved delay is fetched and, when non-zero, applied with `set_property sub-delay`; unload / `loadPath` resets it to 0. Buttons shift by ±100 / ±1000 ms, clamped to ±60 s; the state updates immediately, the command is sent quietly and the value is saved via `subtitleDelaySet(snap.path, snap.playback, ms)`; a footer notice reads "Subtitle delay: +1.0 s" / "Subtitle delay: 0.0 s".
  - **`SubtitleMenu.tsx`.** Tracks view gains a "Subtitle delay" card under the track list: Reset (disabled at 0), −1 s / −0.1 s / current value / +0.1 s / +1 s, step buttons disabled at the ±60 s limit, hint "Positive values show subtitles later. Saved for this video." The panel stays open while adjusting.
  - **Follow-up (user feedback):** the subtitle menu no longer covers the video. It is a docked side panel (`w-[22rem]`, right of the stage, below the header and above the control bar) and the stage shrinks beside it (`right-[22rem]` → ResizeObserver → `player_set_video_rect`), so the host stays visible and keeps playing while tracks, delay or files change. `subMenuOpen` is no longer part of `hideHost` (the host is never parked for the menu); choosing a track, adding a file, downloading or dropping a file no longer closes the panel — it closes with Esc, CC or X (the footer notices still appear in the control bar).
- **Gate:** `npm run build`, `cargo check`, 70 lib tests pass. **[you]:** restart the dev app (Rust + DB changes). With a video playing and subtitles on: open CC → the subtitle panel docks on the right and the video shrinks beside it, still playing; Subtitle delay → +1 s → subtitles visibly shift later while you watch, footer shows "Subtitle delay: +1.0 s"; select another track → subtitles switch without the panel closing; −0.1 s steps back and the value updates; Reset returns to 0.0 s and subtitles realign; set +1.0 s, close the player and reopen the same episode → the delay is restored and the menu shows +1.0 s; a different video starts at 0.0 s; Esc / CC / X closes the panel and the video returns to full stage width; "Find subtitles" works inside the narrower panel.

**C5 — Subtitle style** *(done, incl. follow-up)*
- Global settings applied live: font, weight (Regular/Bold) + italic, size, colour, outline/background, position; ASS override Force/Scale/Strip/None (default Scale). Editable in Settings and in the player's subtitle panel; preview is drawn in the user's configured subtitle language.
- Implementation notes:
  - **Settings (`models.rs`, `db.rs`).** Eleven fields on `AppSettings` (serde defaults mirror mpv's defaults): `subtitle_font` (`""` = `sans-serif`), `subtitle_font_size` (38), `subtitle_color` (`#ffffff`), `subtitle_outline_size` (1.65), `subtitle_outline_color` (`#000000`), `subtitle_background_color` (`#000000`), `subtitle_background_opacity` (69 % ≈ mpv's `#AF000000`), `subtitle_position` (100 = bottom), `subtitle_bold` (false), `subtitle_italic` (false), `subtitle_ass_override` (`scale`). `AppSettings::sanitize_subtitle_style` clamps sizes (font 12–120, outline 0–12, position/opacity 0–100), normalises colours to `#rrggbb` (`#rgb` expands; invalid → default), strips control chars and caps the font name at 100 chars, and maps the ASS override to `no | scale | force | strip`. Called on save and read; `save_settings` / `get_settings` persist the keys as `settings` rows. Test `subtitle_style_settings_round_trip_and_sanitize`.
  - **Applying (`player.rs`, `lib.rs`).** `subtitle_style_commands(settings)` builds ten `set_property` commands: `sub-font` (name or `sans-serif`), `sub-font-size`, `sub-color` (`#FFRRGGBB`), `sub-border-size`, `sub-border-color`, `sub-back-color` (`#AARRGGBB` from colour + opacity), `sub-pos`, `sub-bold`, `sub-italic`, `sub-ass-override`. mpv's plain-text renderer only offers regular/bold (+ italic), hence the segmented weight + Italic toggle. `apply_subtitle_style(settings)` pushes them to the attached session (no-op when none). Called from `save_settings` (live update while the player window is open), after `attach_session` in `attach_player_window`, and before every `player_load`. `save_settings` now takes the `AppHandle` and emits `"settings-changed"` so an open player window picks up edits made in the main window. Tests `subtitle_style_commands_apply_every_style_property`, `subtitle_style_commands_clamp_bad_values`.
  - **Font list (`player.rs`, `Cargo.toml`).** `list_system_fonts` Tauri command enumerates installed families via DirectWrite (`DWriteCreateFactory` → `GetSystemFontCollection` → `GetFamilyNames`, en-US), sorted case-insensitively and deduped (`normalize_font_list`); non-Windows returns an empty list. Needs the `Win32_Graphics_DirectWrite` feature of the `windows` crate. Tests `font_list_is_sorted_and_deduplicated`, `directwrite_lists_installed_fonts` (actually enumerates on Windows). Frontend: `api.listSystemFonts()`, cached for the session.
  - **Shared frontend model (`src/lib/subtitles/style.ts`).** `SubtitleStyle` (camelCase mirror of the eleven fields), `SUBTITLE_STYLE_DEFAULTS`, `subtitleStyleFromSettings` / `applySubtitleStyleToSettings`, `subtitleStyleCommands` (same ten commands), and `previewLanguagesForSetting` / `previewLanguageFor` — splits `subtitle_language` on commas, maps names/codes (alias table, ~45 languages with native sample sentences, RTL for ar/ur/fa/he) to a sample line, unknown tokens fall back to the English sample labelled with the raw token.
  - **Shared controls (`SubtitleStyleControls.tsx`, `ui/color-picker.tsx`, `ui/popover.tsx`, `lib/ui/pickers.ts`).** Preview language chips + Reset; live preview box over a video-like gradient backdrop (so black background-box opacity, outline and colours are actually visible), drawn with font, weight, italic, colour, size, outline via text-shadow, background box, vertical alignment, RTL `dir`; searchable `FontPicker` (Default + installed fonts rendered in their own face + "Use “query”" custom option); Weight via the app's `SegmentedTabs` (Regular/Bold) plus an Italic icon toggle styled with the same tab tokens; sliders for size (12–120), position (0–100 step 5), outline (0–8 step 0.25), background opacity (0–100 step 5) drawn with a custom `.wf-slider` track/thumb in `index.css` (no native range track/border, filled portion via `--wf-fill` per `--primary`); three `ColorPicker`s built on `react-colorful` (`HexColorPicker` + `HexColorInput`) in a 288 px popover styled like the bento picker (160 px rounded canvas block, 18 px hue bar, 20 px pointer) with just a colour swatch + hex input row and no preset grid; ASS/SSA override select with explanation. `compact` = single-column for the side panel. Both pickers open in `Popover` (portal to `body`, `position: fixed`, overlaps the content below instead of pushing it; flips above the trigger when short on space; clamped to `[data-picker-bounds]` — the subtitle panel — so it never covers the native video host; repositions on scroll/resize; closes on outside pointer press). Esc coordination: `Popover` registers in `lib/ui/pickers.ts` and stops immediate propagation on Esc, the subtitle panel ignores Esc while `hasOpenPicker()`.
  - **Settings UI (`SettingsView.tsx`, `types.ts`).** "Subtitle Style — Built-in Player" block holds one `subtitleStyle` state rendered through `SubtitleStyleControls` with `languageSetting={subtitleLanguage}`; wired into the existing debounced auto-save payload.
  - **Player panel (`PlayerWindow.tsx`, `SubtitleMenu.tsx`).** `SubtitleMenu` gains a third view `"style"` (back arrow for any non-tracks view; a "Subtitle style" entry card under the delay card opens it; Esc in search/style returns to tracks). `PlayerWindow` loads the style from `api.getSettings()` once ready, refreshes on `"settings-changed"`, and `handleStyleChange(patch)` applies optimistically, sends `subtitleStyleCommands` immediately via quiet commands, and debounces `api.saveSettings` by 350 ms (flushed on unmount; refreshes skipped while a save is pending so they cannot undo newer edits).
- **Gate:** `npm run build`, `cargo check`, 75 lib tests pass. **[you]:** restart the dev app (Rust + Cargo.toml changed). Settings → Subtitles → Subtitle Style: font picker opens as a dropdown overlapping the content below (not pushing it), lists installed fonts (each shown in its own face) and filters as you type; pick a font → preview and playing subtitles use it; Regular/Bold tabs and the Italic icon toggle update live; preview language chips follow your configured subtitle languages (Arabic RTL + English) and switch the sample live; each colour swatch opens a `react-colorful` popover (canvas + hex field, no preset grid) that overlaps the content below and updates live; background opacity visibly changes the box in the preview (and on the video); sliders have a thin filled track without a border; ASS override behaves as before; Reset restores defaults. In the player: press `C`, open "Subtitle style" → the same controls, font/colour popovers overlap the controls below but stay clamped inside the side panel (never over the video), changes apply to the playing subtitles immediately and persist after closing/reopening the player and appear in Settings (the panel stays docked, video still playing); changes saved in the main window update the open player panel. Esc closes an open colour/font picker first, next Esc returns to the track list, next closes the panel. With an ASS track: Scale keeps signs in place, Force applies the controls over ASS styling, Strip ignores ASS styling, None leaves ASS untouched.

**Player chrome polish (after C5)**
- **Footer** is now 72 px (`h-[4.5rem]`): 4 px top + 20 px seek bar + 36 px buttons + 12 px below the buttons (previously the gap above the buttons was larger than below). Stage, subtitle side panel (`bottom-[4.5rem]`) and toast offsets follow.
- **Start over → Stop** moved out of the header into the footer as a square **Stop** icon button (`Square`, filled) placed right after Play/Pause (before the ±10 s buttons), shown only when the loaded/ended source has a media item. It clears the bookmark and **stops at the beginning without auto-playing**: while loaded it seeks to 0 and pauses (`stopAtZero`); after EOF it reloads the file paused at 0 (`loadPath(..., startPaused)` sends `set-paused true` right after the load). Header shows the icon-only logo (`/icon.svg`, 24 px) next to the title.
- **Auto-hide only in fullscreen.** `canAutoHide` now also requires `isFullscreen`: in a windowed player (normal or maximized) the header and footer never auto-hide and the 3 s timer is never armed. Leaving fullscreen clears any pending timer and immediately restores the chrome; entering fullscreen during playback re-arms the timer.
- **Drag anywhere:** pressing and dragging any non-interactive part of the window (header, footer, empty/error panels) calls `appWindow.startDragging()` from a root `onPointerDown` (skips buttons, inputs, sliders, menus, pickers and the subtitle side panel). Over the native video host — which sits above the webview — the Rust pointer watcher starts the drag itself: on a fresh left-button press inside the host rect it calls `ReleaseCapture()` + `SendMessage(WM_NCLBUTTONDOWN, HTCAPTION)`, Windows' native window-move loop (needs the `Win32_UI_Input_KeyboardAndMouse` crate feature for `GetAsyncKeyState`/`ReleaseCapture`). The parked 1×1 host is ignored.
- **Colour popover** padding is 12 px with a 16 px outer radius (inner 4 px per the concentric formula), so the 20 px pointers are no longer clipped at the canvas edges.

### Phase D — Shortcuts and comfort

**D1 — Keymap and shortcuts**
- `shortcuts.ts` with the default bindings table (§ M4), matcher, user overrides storage; keys wired to player commands.
- **Gate:** `cargo test`/node check for matcher; manual [you]: every default shortcut does its action; typing in a menu/search does not seek the video.

**D2 — Remap UI**
- Settings → Playback key capture: click action → press keys → saved; conflict warning; reset one / restore all.
- **Gate [you]:** remap one action, restart the app, the new key works in the player and the old key no longer does; restore defaults works.

**D3 — Feedback and chapters**
- OSD toasts (volume, speed, delay, seek jump), shortcut cheat-sheet (`?` or F1), chapter list + ticks on the seek bar, audio track menu (`V`).
- **Gate [you]:** each toast appears with the right value; chapter ticks match an mkv with chapters; jumping to a chapter lands on it; audio switching changes the spoken track.

**D4 — Mini player and remembered prefs**
- Mini player (small always-on-top player window, hover bar), remembered volume / speed / fullscreen preference / last-used audio & subtitle track per language.
- **Gate [you]:** enter/exit mini player while playing; restart the app → volume, speed and track choices return.

### Phase E — Later (not in this pass)

Next-episode queue in the player (N / Shift+N), countdown on end, pre-warm next stream, "not downloaded → find download". Intro/credits skip markers remain out of scope.

**Layout decision (A5): layout B — opaque window, React chrome laid out around a non-overlapping native video rectangle.**
- **Layout A (tried first, rejected):** `.transparent(true)` + transparent `background_color`, React stage filling the window, host child placed at `HWND_BOTTOM` under the WebView2. Result: the transparent WebView2 showed the *desktop* behind the window (DWM glass) straight through — the sibling host below it was invisible. Raising the host to `HWND_TOP` made the video appear immediately, proving the host/mpv embedding works and that WebView2's transparent surface does not composite sibling HWNDs beneath it.
- **Layout B (adopted):** plain opaque dark window (`Color(11, 11, 12, 255)`); the native host is a child sibling layered **above** the WebView2 inside the stage rectangle; React chrome lives in a 48 px header and a reserved 64 px bottom bar that never overlap the host. Confirmed: a DOM element cannot be drawn over the native video, so overlays (menus, toasts, dialogs) must open outside the stage rect, or the host rect must shrink while they are open — decide per overlay in A6. (A6 decision: full-screen DOM panels park the host off-screen at `(-10, -10, 1, 1)`; small notices go into the header/footer strips.)
- **Consequences for A6/A7:** auto-hiding chrome cannot float over the video; fullscreen hides the header/footer so the stage fills the window (the same `player_set_video_rect` reports the new rect). During a live window resize the host follows the React-reported rect (ResizeObserver → IPC → `SetWindowPos`), so it can lag the window edge by a frame or two; revisit with a `WM_SIZE`/`WM_WINDOWPOSCHANGED` hook on the host if visible.
- **Spike evidence (dev build, sample 4K MP4):** video renders letterboxed inside the stage rect (window screenshots: empty state, playing state, mid-file frame after seek); seeking updates the frame (`positionMs` 1800 after `["seek", 1.8, "absolute"]`); resizing the window to 900×560 repositions the host to 884×439 at y=48; closing via the header ✕ or `player_close_window` stops mpv (no leftover `mpv.exe`) and closes the window; re-open attaches a fresh session; exactly one `WatchflowVideoHost` child and one mpv per player window; StrictMode double-mount reuses the live session.

---

## 4. Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| WebView2 overlay (transparency/z-order/input) does not work reliably | A5 tests layout A vs B up front; B needs no transparency and keeps the same API |
| mpv process or pipe lifecycle bugs (zombies, stale pipe) | Single owner in `PlayerState`; kill on window close and on app exit; unique pipe name per spawn; readiness ping before first command; A3/A8 gates |
| Installer size and GPL | Size stated in release notes; mpv runs as separate process; licence text included; external players remain an option |
| Subtitle styling differs for ASS vs SRT | `sub-ass-override=scale` default; style controls documented as applying to SRT and to ASS only when override is Force |
| Auto-completion surprises (credits, extras) | Only the end tail (last minute; last 10% for very short playables) or EOF, 60 s minimum duration, once per session, Undo toast for newly marked items (Undo never moves playback) |
| `toggle_episode_watched` reused accidentally | B2 splits it into idempotent mark/unmark and routes every call site through them |
| Progress write frequency | 5 s heartbeat, immediate on state changes, single upsert per write |
| Shelf drifting from status shelves | Shelf only reads status and progress; its only write is clearing a bookmark |
| Database logic regressions | B1–B3, B5, B6 land as Rust tests on an in-memory DB before the UI is wired |

## 5. Decisions (settled)

- **Engine:** bundle `mpv.exe` in the installer (SHA-256 pinned download via `npm run player:fetch-mpv`), embedded in a Watchflow child window via `--wid` + named-pipe IPC.
- **Player UI:** separate Watchflow player window, not an overlay in the main window.
- **Status labels stay as they are** — `in_progress` remains **Active** (media-agnostic for future games/books).
- **The episode-progression card is called Next Episode**; **Up Next** remains the planned priority only.
- **"Mark Completed" on a TV show ticks the remaining episodes**; X on a shelf card clears only the bookmark; the home shelf has Continue Watching, Next Episode, Continue Rewatching.
- **Playing never changes status**; only ticking a previously unticked playable does, through the same recompute as a manual tick.
- **Work order:** Phase A first, step by step, each step's test gate passed before the next.
