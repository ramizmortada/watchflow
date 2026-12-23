# Built-in Player — Plan

Status: **Phases A–F are done** (A–D shipped in v0.2.16; E, F and refinement Rounds 2–5 shipped in v0.2.17; manual UI checks still open).
Out of scope: skip/intro markers, audio fingerprinting, casting, transcoding.

---

## 1. Settled rules

**Three layers, never mixed:** title status (`media_items.track_status`), watched records (`watched_episodes`, `media_files.watched`), resume points (`playback_progress`).

- **Playing never changes status.** Play, pause, seek, close and Stop never write status; a Completed title stays Completed on rewatch. Status changes only when watched records change: a manual tick/unmark/status pick, or the player completing a playable that was **not already ticked**.
- **Completion:** duration known and ≥ 60 s, and either EOF or position in the end tail `min(60 s, 10% of duration)`; once per session. Seeking into the tail counts. Undo toast (8 s) only when newly ticked. **No automatic diary entries** — the toast offers **Log entry**.
- **Status transitions** (one backend helper `apply_track_status`): user **Completed** on TV ticks the remaining episodes (undo restores the exact prior state, incl. bookmarks it cleared); Planned/Untracked clears TV ticks; On Hold/Dropped change nothing. Ticking any playable clears only its own bookmark.
- **Labels:** `in_progress` stays **Active** globally (media-agnostic); only the title-page `StatusMenu` shows **Watching** for Movies/TV (`inProgressLabel`).
- **Next Episode** = episode progression (TMDB order, anchor = latest-watched tick, next unticked after it else first gap; only Active shows with no paused bookmark). **Up Next** is the planned priority only — never mixed up.
- **Home shelf:** Continue Watching (paused, not Completed) · Next Episode (Active, unpaused) · Continue Rewatching (paused, Completed). 12 per section, hidden when empty. **X** clears only the bookmark.
- **Resume:** start at 0 if no row, finished, < 15 s, or within 60 s of the end; else the saved position. Save every 5 s and on pause/seek/track change/close; `watch_seconds` grows by played time only.
- **Entries** are the diary (rewatch counts live there), never history or the queue.
- **Layout B:** opaque window; the native mpv host is a child window layered above WebView2 inside the React-reported stage rect. **No DOM over the video** → docked panels sit beside the stage and shrink it; **OSD toasts are drawn over the video by mpv** via `osd-overlay` (compact ASS event top-left — a rounded translucent chip since Round 5.1, independent of `--osd-level=0`) so they never shift the stage or wake hidden chrome; **Round 4:** the completion toast and the next-episode countdown are also drawn over the video by mpv (`osd-overlay` id 2) as bottom-right cards, with button hit regions reported to the Rust pointer watcher (the 40 px message strip is gone), and the 72 px footer holds notices. Only fullscreen auto-hides chrome.
- **Engine:** bundled `mpv.exe` (SHA-256 pinned, `npm run player:fetch-mpv`), `--wid=<host>` + JSON IPC over a named pipe. One `player` window rendered by the same bundle (`?player=1`), reused for every playable.

### Code map

| Area | Where |
| --- | --- |
| mpv process, IPC, host HWND, drop target, pointer watcher | `src-tauri/src/player.rs` |
| Commands, screenshot / prefs / episode plumbing | `src-tauri/src/lib.rs`, `models.rs`, `db.rs` |
| Player shell, panels, toasts, shortcuts, mini player | `src/components/player/PlayerWindow.tsx` (+ `PlayerDockedPanel` shared shell, `SubtitleMenu`, `PlaybackPanel`, `PlaylistPanel`, `NextEpisodeCard`, `ChapterMenu`, `ShortcutsPanel`, `ShortcutSheet`, `ControlBar`, `SeekBar`) |
| Pure player logic | `src/lib/player/` (`shortcuts.ts`, `mouse.ts`, `playlist.ts`, `chapters.ts`, `prefs.ts`, `tracks.ts`, `progress.ts`, `api.ts`) |
| Play entry point for all Play/Stream buttons | `src/lib/playback.ts` (`openInPlayer`) |
| Settings remap UI | `src/components/PlayerShortcutsSettings.tsx`, `src/components/PlayerMouseSettings.tsx`, `src/components/SettingsView.tsx` |
| Main-window header & pages | `src/App.tsx` (header, sidebar, download bridge), `ListsView.tsx`, `StatsView.tsx` |
| Checks | `scripts/check-player-shortcuts.mjs` (189), `check-player-d3.mjs` (54), `check-player-d4.mjs` (79) |

**Persistence:** tables `playback_progress`, `subtitle_prefs` (delay + remembered audio/sub tracks per playable), `screenshots`; settings keys `player_mode`, `player_shortcuts`, `player_mouse_buttons`, `player_volume`, `player_speed`, `player_fullscreen`, `player_mini_pos`, `screenshot_dir`, plus the subtitle-style fields.

---

## 2. Done (compact)

### Phase A — Foundation

| Step | Shipped |
| --- | --- |
| A1 | `scripts/fetch-mpv.mjs` pins + verifies mpv, extracts `mpv.exe` + licence to `src-tauri/binaries/`, `bundle.externalBin`. |
| A2–A3 | `player.rs`: mpv locator, spawn-args builder, named-pipe JSON IPC with one owning thread, `PlayerSnapshot` + observed properties, `player_probe` / `player_ensure` / `player_command` / `player_get_state` / `player_shutdown`. |
| A4 | Dedicated frameless dark `player` window (async window commands; `WindowRouter` renders `PlayerWindow` for it), `player_open_window` / `player_close_window`, capabilities. |
| A5 | Host child HWND (`WatchflowVideoHost`) + `--wid`; **Layout B** chosen (transparent WebView2 cannot composite a sibling host beneath it); `player_set_video_rect` moves the host; attach serialized by `ATTACH_LOCK`. |
| A6 | Control bar: play/pause, seek bar (buffered, hover preview), volume/mute, ±10 s, fullscreen, buffering/error/finished states, header window buttons; Rust pointer watcher emits `player://pointer-active` to bring chrome back; host parked at `(-10,-10,1,1)` for DOM-only panels. |
| A7 | Settings → Playback `player_mode` (Built-in default choice / detected external / system default). Every Play/Stream button routes through `openInPlayer`; stream URLs play via the existing localhost range server. |
| A8 | Lifecycle: crash detection (`crashed_snapshot` + error panel), recovery via shared attach helper, rapid-click queue, teardown on window close / main close / app exit (`RunEvent::Exit`). |

### Phase B — Tracking

| Step | Shipped |
| --- | --- |
| B1 | `playback_progress` table; `resume_position`, `is_completion`, `CompletionTracker`; `get_playback_state` / `save_playback_progress` / `clear_playback_state`. |
| B2 | Idempotent `mark_episode_watched` / `unmark_episode_watched`; ticking clears that episode's bookmark; recompute only when newly ticked. |
| B3 | `apply_track_status` for every status path; user-Completed ticks remaining TV episodes with `complete_title_manually` / `undo_manual_completion`; `complete_playable` / `undo_playback_completion`; entry sync through the same helper; app-wide toast with Undo. |
| B4 | `PlaybackTracker` (start at resume point, 5 s heartbeat + on pause/seek/track change/close, played-time `watch_seconds`, completion → `complete_playable`, Undo + **Log entry** toast in the footer strip, **Start over**/Stop clears the bookmark); `PlaybackContext` travels in the snapshot; main window listens for `player://library-changed` and `player://log-entry`. |
| B5 | Home shelf commands (`list_home_shelf`, `dismiss_bookmark`) + `HomeShelf.tsx` (Continue Watching · Next Episode · Continue Rewatching, X clears bookmark only); `attach_paused` on media items; `libraryPlayTarget` / `libraryPlayLabel`; resume labels and thumbnail progress bars. |
| B6 | `get_show_next_episode` + Next Episode card on show pages (Play local file / Download when off disk, Mark as Watched); default season picker; shelf eye button. |

### Phase C — Subtitles & chrome polish

| Step | Shipped |
| --- | --- |
| C1 | Shared resolver `resolve_playable_subtitles` (disk → SubDL auto-download → cached files, cached list) used by the player and external players; `PlaybackMeta.file_path` for torrent streams. |
| C2 | `sid` observed; subtitle track list (`tracks.ts`), select / Off, `C` cycling, footer notice, `sub-add` on load. |
| C3 | OLE drop target on the host window (`player://files-drag` / `files-dropped`) + webview drop for chrome; add subtitle file; SubDL search/download inside the panel. |
| C4 | Per-playable subtitle delay (`subtitle_prefs`), ±0.1 s / ±1 s, Reset, restored on reopen; menu became a **docked right side panel** (`w-[22rem]`) that shrinks the stage instead of covering the video. |
| C5 | Global subtitle style (font, weight/italic, size, colours, outline, background opacity, position, ASS override) with DirectWrite font list, `SubtitleStyleControls` + colour popovers clamped to the panel; editable in Settings and in the panel, applied live via `settings-changed`. |
| Polish | 72 px footer; **Stop** button in the footer (clears bookmark, stops at 0 paused, no auto-play); auto-hide **only in fullscreen**; drag anywhere (JS pointer-down on chrome; Rust watcher starts native window drag on left press over the host). |

### Phase D — Shortcuts & comfort

| Step | Shipped |
| --- | --- |
| D1 | 13-action remappable keymap (`shortcuts.ts`, physical `KeyboardEvent.code`, canonical bindings, override merge, conflict-free, typing guard); player keydown dispatch; `AppSettings.player_shortcuts` with Rust sanitize. |
| D2 | `PlayerShortcutsSettings` remap editor (click-to-record via `keyCapture.ts`, Esc cancels, Backspace resets, conflict Replace/Cancel with Unbound state, per-row reset, Restore defaults); `check:shortcuts`. |
| D3 | `aid` observed; OSD pills in the header strip; Chapters (`chapters.ts`, seek-bar ticks, hover name, `ChapterMenu`, footer button); full-stage F1 cheat-sheet (replaced by the Shortcuts panel tab in E3); audio track menu. |
| D4 | Mini player (same window/mpv session, 400×261 always-on-top, auto-hiding 36 px bar, `F` restores); remembered global volume/speed/fullscreen (`player_prefs_get/set`); speed presets; per-playable audio/subtitle track memory (`subtitle_prefs.audio_track` / `sub_track` via descriptor signatures); prefs debounce + flush on close. |
| D5 | One tabbed docked side panel `PlayerSidePanel` (Subtitles · Playback, footer buttons open/toggle tabs, `V` = Playback); `PlaybackPanel` (audio tracks, speed chips 0.5–2×, ±1 min / ±5 s seek, frame stepping); all button `focus-visible` rings removed app-wide. |
| D6 | `screenshots` table + `player_take_screenshot` (PNG with subtitles, collision-safe names, asset scope, title link); Take screenshot + folder picker in the Playback tab; title-page **Screenshots** tab (grid + lightbox); header PiP button; `SlidersHorizontal` parity. |
| D7 | Mini position memory (`player_mini_pos`, visible-monitor check); Playback footer/tab icons aligned (`Captions`, `SlidersHorizontal`, then `ListVideo` for Chapters — icon moved to Playlist and Chapters got `BookMarked` in E6); screenshot sort toggle, compact preview, context menu, header title → `player://open-title` focuses the main window. |
| D8 | Per-title `<Title> Screenshots` folders; moved screenshots re-located + row repaired; delete + multi-select (`delete_screenshots`); screenshot source metadata (`source_path`, season/episode, file id); **Open in player at `<time>`** (`openInPlayer(..., { startAtMs })` + `player://seek-to`); app Tooltips replace native `title` in the Playback tab and screenshot cards. |
| D9 | Title-page status shows **Watching** (`StatusMenu inProgressLabel`); remembered section tab per title (`watchflow_title_tab_v1:<mediaId>`, loading-safe restore); hooks-order crash fix in `MediaDetailView`; Screenshots select toggle + floating selection bar; Entries icon `LayoutList` everywhere. |

### Phase E — Player controls & chrome

| Step | Shipped |
| --- | --- |
| E1 | One shared 19-action catalog (`src/lib/player/mouse.ts` + Rust `PLAYER_MOUSE_ACTIONS`/`PLAYER_MOUSE_DEFAULTS`) for 8 gestures: left, double, right, middle, back, forward, wheel-up, wheel-down. Defaults: Left = Play/Pause, Double = Fullscreen, Right = Playback panel, Middle/Back/Forward = Nothing, Wheel = Volume ±5 %. `AppSettings.player_mouse_buttons` (`sanitize_player_mouse_buttons`); `PlayerMouseSettings.tsx` grouped selects with per-row reset + Restore defaults; live refresh via `settings-changed`. Rust `GestureMachine` (25 ms polling, 4 px drag threshold, `GetDoubleClickTime()` deferred single only when `double` is bound, single fires at once otherwise, drag via `start_window_drag()`), `WheelAccumulator` (120 units/notch, direction reversal resets partial) fed by a `WH_MOUSE_LL` hook on the watcher thread (foreground player + cursor over host only, unhooked on teardown); emits `player://mouse-action { gesture }` to the `player` window; pure Rust tests. Shortcuts panel shows **Mouse & wheel**. |
| E2 | Top-left OSD pill overlays the header title area (title dims and returns); `wake()` + `!osd` in `canAutoHide` so it reappears in hidden-chrome fullscreen; new texts "Play"/"Pause", "Fullscreen", "Next episode · SxxExx", "No next episode on disk", "No previous episode on disk" (plus existing volume/seek/speed/delay/audio/frame texts). |
| E3 | Full-stage `ShortcutSheet` overlay removed (`sheetOpen` no longer affects the stage/host); `PlayerSidePanel` tabs Subtitles · Playback · Playlist · Shortcuts; `show-shortcuts` (`F1`/`?`) toggles the Shortcuts tab; footer `Keyboard` button; `ShortcutSheet.tsx` is a plain tab body with Keyboard + Mouse & wheel lists and a hint line. |
| E4 | `PlaylistPanel` (tracked TV with `episode > 0` only) with season select, watched count, Now playing / watched / Not downloaded rows, click-to-load downloaded episodes, Find download → `player://open-episode-download` → main window focuses, opens the title and jumps to that episode's download options once per nonce (`MediaDetailView` `downloadTarget`/`onDownloadTargetConsumed`). Pure `buildPlaylistRows` / `seasonNumbers` / `playlistRowTarget` in `playlist.ts`, covered by `check:d3`. |
| E5 | `next-episode` (`KeyN`) / `prev-episode` (`Shift+KeyN`) in `PLAYER_ACTIONS` (13 → 15); `resolveAdjacentTarget` (next may have `filePath: null` for Find download; prev skips missing; crosses seasons); countdown card `NextEpisodeCard` (10 s, Play now / Cancel / Find download) in footer strip and mini bar, triggered in completion tail or EOF for TV with a next target, cancelled by Cancel/Esc/Undo/manual load, suppressed per playable key; OSD when no target. |
| E6 | Fullscreen moved to the header only; Open file became the leftmost footer icon (`FolderOpen`); `ListVideo` = Playlist, `BookMarked` = Chapters; footer order Open file · Play/Pause · Stop · −10 s · +10 s · time · volume/mute · Subtitles · Playback · Playlist (TV) · Chapters · Shortcuts; header windowed: Mini, Fullscreen, divider, Minimize, Maximize, Close; fullscreen: Mini, Exit fullscreen. |

### Phase F — App header & page chrome

| Step | Shipped |
| --- | --- |
| F1 | Header page-name pill (same style as title/person/list pills) with sidebar icon + label for Home · Discover · Notifying · Downloads · Settings · Library/Movies/Shows (follows `mediaTypeFilter`) · Directors · Diary · Entries · Lists · Stats, placed after Back/Forward/Refresh; title/person/list pills keep priority. Sidebar Diary icon swapped `BookOpen` → `CalendarDays`. |
| F2 | `StatsView` and `ListsView` drop their `<h1>` + description and use one bordered toolbar row (`border-b`): Stats keeps the timeframe select right-aligned; Lists merges search, filter tabs and Import to List / New List into one wrapping row. **Round 2:** both now use the standard sticky full-bleed toolbar row (`sticky -top-6 z-30 -mx-6 -mt-6 … px-6 py-3 backdrop-blur-md`) like Discover/Directors/Downloads/YtsSearch; Stats' timeframe select is left-aligned at a fixed `w-44` with a full-width trigger. |

### Round 2 — second refinement round (done)

| Area | Shipped |
| --- | --- |
| Click timing | `GestureMachine`: a valid left release emits `left` immediately (no single-click delay); a second press starting within `GetDoubleClickTime()` of the last click and releasing within `DOUBLE_CLICK_SLOP_PX` emits `double` (the first `left` already fired). `LeftPress` stores `down_at`; removed `double_click_enabled`/`pending_single` and the `Tick` event. |
| Message strip | OSD, completion toast and countdown live in a 40 px strip (`top-12 h-10`) below the header, never over header/footer; stage shifts to `top-[5.5rem]` while shown; countdown blocks auto-hide; mini bar unchanged. |
| Footer order | Play/Pause · Stop (conditional) · −10 s · +10 s · **Open file** · time · volume · Subtitles · Playback · Playlist (TV) · Chapters · Shortcuts. |
| Controls settings | Keyboard/mouse editors moved to their own **Controls** section in Settings (nav item + `#settings-controls`), reachable from the Shortcuts panel via `player://open-settings { section: "controls" }`. |
| Mouse dropdown | Custom grouped `Popover` listbox (`MouseActionSelect`) instead of native `<select>`; copy says single click acts immediately. |
| Borders | Softened borders on `PlayerMouseSettings`, `PlayerShortcutsSettings`, Stremio addon rows; subtitle style preview border removed. |
| Docked panels | Shared `PlayerDockedPanel` shell: identical top/bottom offsets, 48 px header, 13 px header title/tab size, `PanelRightClose` collapse button (AI sidebar style). **Shortcuts** is its own docked panel (not a tab beside Subtitles/Playback/Playlist) with a button opening Settings → Controls. |
| Header pill | On Library status/priority/tier pages the pill names the active filter (Planned, Active, Completed, To Revisit, On Hold, Dropped, Untracked; Up Next, High Priority, Someday; Favorite, Loved, Liked, Mixed, Disliked, Unrated) with its icon, regardless of `mediaTypeFilter`. |
| Toolbars | Stats and Lists match the standard sticky full-bleed second-header toolbar (height, padding, full border); Stats control left-aligned at a stable width. |

### Round 3 — third refinement round (done)

| Area | Shipped |
| --- | --- |
| OSD over video | `showOsd` draws an ASS-event overlay with mpv `osd-overlay` (`playerCommands.osdOverlay` / `clearOsdOverlay`, positional args id / format / data / res_x / res_y) in a 1280×720 coordinate space, **top-left** (`\an7\pos(16,14)`), compact (`\fs13`, `\bord6` padding) white text on a subtle dark box — the earlier small pill look, square-cornered because mpv draws it (`build_spawn_args` adds `--osd-border-style=opaque-box`; box fill via `\3c&H1F1E1E&`, ~84% opacity via `\3a&H28&`); text is ASS-escaped (`\N`, `\{`). The overlay clears after `OSD_MS` and on unmount. OSD no longer uses the message strip or React state, never shifts the stage and never wakes hidden chrome; the message strip is now only the completion toast + next-episode countdown, and the mini bar shows only the title. |
| Panels split | Every docked panel is standalone — **Subtitles** (`Captions`), **Playback** (`SlidersHorizontal`), **Playlist** (`ListVideo`), **Chapters** (`BookMarked`), **Shortcuts** (`Keyboard`) — each wrapping itself in `PlayerDockedPanel` with its own close button and dialog body; no tabs. `PlayerSidePanel.tsx` deleted. `SubtitleMenu` header switches to a Back row + sub-view title ("Find subtitles" / "Subtitle style"). Only one panel open at a time. |
| Playlist season selector | Season dropdown uses the app's custom `Select` (`size="sm"`, `w-36`) beside the visible "Season" label instead of a native `<select>`. |
| Playlist rows | Leading 16 px icon slot on every row: filled emerald `Play` for the playing episode, `Eye` for watched (including watched but not-downloaded rows). Removed the right-side "Now playing"/"Watched" text and the `Check` icon; code (`w-14`), name and runtime stay. |
| Copy | Mouse action hints, `ControlBar` comments, `ShortcutSheet`/`PlayerDockedPanel` comments and related `PlayerWindow` comments now say "panel" rather than "tab". |
| Settings borders & Controls layout | Fixed the invalid `hsl(var(--border)/0.5)`-style border/divider utilities in `PlayerShortcutsSettings`, `PlayerMouseSettings`, the Stremio add-on rows and the add-on section divider — `--border` already carries an alpha slash, so these declarations were invalid at computed-value time and fell back to `currentColor`, drawing near-white harsh borders. They now use `border-[hsl(var(--border))]` / `divide-[hsl(var(--border))]` like the rest of Settings; `SubtitleStyleControls` (font trigger, search field, language pills, ASS separator) was normalized to the same token. Removed the outer card and the extra "Player Controls" heading from Settings → Controls: **Player Shortcuts** and **Player Mouse & Wheel** are now plain sections with the standard Settings heading style and one subtly bordered list each (no box inside a box). |

### Round 4 — fourth refinement round (current working tree)

| Area | Shipped |
| --- | --- |
| Bottom-right overlay cards | The completion toast ("Marked as watched" + Undo / Log entry) and next-episode countdown ("Next episode in N" / "Not downloaded" + Play now / Find download / Cancel) moved out of the clipped message strip and are drawn by mpv **over the video at the bottom-right**, stacked above the corner like the OSD. New pure module `src/lib/player/overlayCards.ts` (`layoutOverlayCards(cards, width, height, scale)`) builds ASS event lines + click/block regions in the stage's physical pixel space (scaled by `devicePixelRatio`); `PlayerWindow` keeps its toast/countdown state, sends `osd-overlay` id 2 and `player_set_overlay_regions` whenever the cards or stage size change, and clears both on unmount/shutdown. The message strip and its stage shift were removed (the stage is always `top-12` while chrome is shown); the mini player keeps its DOM `NextEpisodeCard` in the hover bar. Visuals: card `#141418`, rounded 10 px, emerald border for the toast and muted border for plain cards, `✓` icon + emerald text for the toast, dim truncated episode meta, emerald-tinted pill buttons with emerald border and a ghost "Cancel". Because mpv's OSD style is `opaque-box`, shape events keep `\3a&HFF&` (the box would otherwise render at the overlay origin top-left) and borders are layered filled rounded rects. Validated with a real mpv `osd-overlay` render probe. |
| Overlay click routing | Rust `player.rs` keeps the reported `OverlayRegion`s (`OnceLock<Mutex<Vec<_>>>`, cleared on fresh attach and shutdown); `hit_test_overlay` picks the topmost region (later regions / buttons win, half-open bounds). The pointer watcher treats presses inside any card region as overlay presses: no video play/pause, no window drag, no wheel volume; a left click released inside the same region emits `player://overlay-action` `{ id }`, which `PlayerWindow` dispatches to the current toast/countdown callbacks. New command `player_set_overlay_regions` (registered in `lib.rs`); `playerApi.setOverlayRegions` helper; new Rust test `overlay_hit_test_returns_topmost_region`. |
| API Configuration section | Settings: the old **AI Companion** nav item/section and the TMDB key block under Library & Playback are merged into one **API Configuration** section (`#settings-api`, nav icon `KeyRound`): custom TMDB API key (enable switch, helper text, "Get a free TMDB API key" link) and optional Gemini API key ("Get a free Gemini API key" link, helper text) side by side as two labelled blocks. Library & Playback now only holds folder icons and the default video player. |
| Mood pill in header | `App.tsx` extracts `MOOD_PAGES` (shared by the sidebar mood list and the header pill). On a mood page (`tab === "library" && mood !== "all"`) the header pill shows the mood's label and its icon/colour (Light amber `Sun`, Heavy blue `CloudRain`, Intense rose `Flame`, Curious teal `Compass`, Uncategorized muted `CircleDashed`) and takes precedence over a stale Library status filter. |

### Round 5 — fifth refinement round (current working tree)

| Area | Shipped |
| --- | --- |
| Overlay cards redesign | `overlayCards.ts` now lays the cards out **side by side** in one row, bottom-aligned at the bottom-right (`margin 20`, `gap 12`, shared height 60 CSS px, last card in the list closest to the corner). Each card has a two-line text block (bold 14 px `#F4F4F5` title + dim 12 px `#A1A1AA` meta, centred vertically, truncated at 260 / 220 CSS px), graphite body `#17181B` with a hairline `#2B2C31` border, emerald `✓` on the toast; buttons are 32 px high, 8 px radius, 13 px text in three kinds — `primary` (emerald fill `#6EE7B7` + dark text), `secondary` (`#25262B` + `#3A3B42` border) and `ghost` (text-only Cancel). Field renamed `text` → `title`; region ids unchanged (`card:toast`, `toast:action:i`, `card:countdown`, `countdown:play|find|cancel`). Countdown title reads `Next episode in N s` / `Not downloaded`. Verified with the real mpv render probe. |
| **Log entry** condition | `PlaybackCompletionOutcome` (`models.rs`, `types.ts`) gains `media_type` and `series_complete`; `complete_playable` (`db.rs`) sets `series_complete` when a **newly ticked** TV episode brings the watched count to the show's total (`total_episodes` when > 0, else the indexed file count; rewatching never counts). `progress.ts::showCompletionToast` offers **Log entry** only for a movie or a `series_complete` episode; regular TV episodes show only Undo with `SxxExx · episodeTitle` as the card meta (PlayerWindow supplies the title as meta when Log entry is offered) and emit no toast/card at all when there are no actions. The first toast action is `primary`, the rest `secondary`; countdown Play now / Find download are `primary` with ghost Cancel. |
| Fullscreen chrome overlay | In fullscreen (ready, file loaded, no panel) the DOM header/footer are not rendered and the stage is always `absolute inset-0` — chrome **never** shifts or shrinks the video. The header and footer live in two owned transparent non-focusable top-level windows (`player-chrome-header`, `player-chrome-footer`, built in `lib.rs` with `.parent(&player)`, `transparent`, `shadow(false)`, `skip_taskbar`, `focusable(false)`, `always_on_top`, `visible(false)`; new commands `player_chrome_prepare` / `player_chrome_set` / `player_chrome_destroy`, hidden/destroyed on close, mini and main-window close). `PlayerChromeOverlay.tsx` renders only the bar (header: title/open title, mini, exit fullscreen; footer: `ControlBar`) in `WindowRouter` for those labels, with `main.tsx` clearing the page background so only the bar shows; actions come back via `player://chrome-action` and state goes out via `player://chrome-header` / `player://chrome-footer` (re-emitted on `player://chrome-ready`). Only one bar is shown at a time: Rust's pointer watcher sends the pointer position relative to the player window in `player://pointer-active` (`{x,y,width,height}` physical px) and `player://pointer-left`; the top 48 CSS px shows the header, the bottom 72 CSS px shows the footer, anywhere else hides both (no focus-based hiding: showing an overlay window could change focus and make the bar flash). Panels in fullscreen fall back to the docked layout with DOM chrome. `player.rs` pointer ownership checks the top-level root, the chrome HWND registry (registered before a bar is first shown) and `GA_ROOTOWNER` so a visible bar always counts as over the player, the registry excludes the bars from video gestures and wheel volume, and `player_set_mini` destroys the chrome windows. |
| Esc + fullscreen OSD | `Escape` now cancels the countdown, else closes an open panel, else **exits fullscreen** (it never closes the window). The fullscreen OSD reads `Fullscreen` when entering and `Windowed` when leaving. |

### Round 5.1 — overlay look & scaling (current working tree)

| Area | Shipped |
| --- | --- |
| Old compact card style restored | `overlayCards.ts` goes back to the old DOM Toast / NextEpisodeCard look in **one compact row**: 40 px tall cards, `margin 16`, `gap 8`, rounded 10, `#141416` body at ~92% opacity, `rounded-10` border ring (emerald-500/40 + emerald `✓` + emerald-300 bold 12 px title for the toast; white/10 border + zinc-200 bold title for plain cards), dim zinc-400 11 px inline meta truncated after the title, 24 px buttons (radius 6) with emerald-400/40 border, emerald-500 15% (`primary`) or 8% (`secondary`) translucent emerald fill and bold 11 px emerald-200 text, and a text-only ghost Cancel. Side by side at the bottom-right when the row fits; otherwise stacked upward right-aligned (last card closest to the corner). Borders are stroke rings over the fill so translucent colours match the CSS layering. Region ids unchanged. |
| Calibrated text + button sizing | libass maps `\fs` to the font's line box, and Segoe UI's is ≈ 1.33 em, so all ASS text was ~25% smaller than the CSS px the layout assumed and CSS-estimated buttons left dead space around labels ("Play now"). `ASS_FONT_SCALE = 1.33` / `assFontSize()` now convert CSS px to `\fs`; `estimateTextWidth` uses a measured Segoe UI advance table (regular + bold, ASCII + `·` `…` `✓`) and `truncateToWidth` takes a `bold` flag; button width = `ceil(labelW + 2 × 8)` and the label is centred by its measured width (verified with a real mpv probe: 9 px ink padding each side, 40 px cards at 1000×700 and 1600×900). |
| OSD toast scale + rounded chip | The OSD overlay no longer uses the fixed 1280×720 coordinate space; it uses the current stage physical size (`osdSurface`, read at call time, fallback window × DPR) with `\fs = assFontSize(12, dpr)`, so its CSS size is identical at every window size / DPI. Visuals now match the old pre-Round-3 header pill: a `rounded-full` chip (26 CSS px tall, radius 13) with white/10 border, white/8 translucent fill, 12 px zinc-100 text and 12 × 4 padding, drawn with the same vector shapes (`layoutOsdToast`, top-left margin 16 × 14, truncated to the surface width). Fallback clear/unmount calls use the current surface size. |
| Fullscreen chrome clearance | `FULLSCREEN_HEADER_ZONE` (48 CSS px) and `FULLSCREEN_FOOTER_ZONE` (72 CSS px) are shared by the pointer zones, the chrome overlay window sizing, the card layout and the OSD. In fullscreen overlay mode the cards reserve the footer strip (`layoutOverlayCards(..., { top: 48, bottom: 72 })`: bottom margin 16 + 72, so they sit above a footer bar) and the OSD sits below the header strip (`topInset 48`: top 14 + 48), so hovering the top/bottom edge shows the header/footer **without ever covering the cards or OSD**, and neither has to jump under the cursor. Docked layouts are unchanged (their DOM chrome is outside the stage). |
| Fullscreen cursor auto-hide | `player_set_cursor_autohide(enabled)` (from `PlayerWindow` while `cursorCanAutoHide`: fullscreen overlay playback, no panel, not loading/dragging) lets the Rust pointer watcher hide the pointer over the video after **1.5 s** of inactivity. mpv disables its embedded `--wid` child window, so hit-testing lands on our host window; `host_wndproc` handles `WM_SETCURSOR` and calls `SetCursor(NULL)` while `CURSOR_HIDDEN` is set (otherwise the default arrow). The watcher restores the cursor on movement, any mouse button, leaving the host / player foreground, hovering a fullscreen chrome bar, or as soon as the UI disables auto-hide (pause not required: it hides whenever fullscreen playback is unobstructed). |

---

## 3. Gates

- **Every step:** `npm run build`, `cargo check`.
- **Rust:** `cargo test --manifest-path src-tauri/Cargo.toml --lib -- --test-threads=1` — 97 lib tests (87 at D9 + E1 gesture/wheel/DB tests; 96 before Round 4 added `overlay_hit_test_returns_topmost_region`).
- **Node checks:** `npm run check:shortcuts` (189), `npm run check:d3` (54), `npm run check:d4` (79).
- No frontend test runner. Video/UI checks are manual and marked **[you]** in the running dev app.

---

## 4. Phase E — player controls & chrome (shipped — compact ledger in §2)

Layout B constraint (A6): the native video host sits **above** the WebView2, so pointer and wheel gestures over the video are detected in Rust (`player.rs` watcher) and sent to the player window as events. Panels dock to the right and shrink the stage; nothing in the DOM is ever drawn over the video. *(Superseded in Round 3: OSD toasts are drawn over the video by mpv's own `osd-overlay`, not in the header strip.)*

### E1 — Mouse & wheel bindings (one shared action list)

**Goal:** every mouse gesture over the video can be mapped to any action from **one shared action catalog** — the same option list for every button and wheel direction, like the keyboard keymap.

**Gestures** (rows in Settings): Left click · Double-click · Right click · Middle click · Back button (X1 / button 4) · Forward button (X2 / button 5) · Wheel up · Wheel down.

| Gesture | Default |
| --- | --- |
| Left click | Play / Pause |
| Left double-click | Toggle fullscreen |
| Right click | Playback panel |
| Middle click | Nothing |
| Back (X1) | Nothing |
| Forward (X2) | Nothing |
| Wheel up | Volume up (+5 %) |
| Wheel down | Volume down (−5 %) |

**Shared action catalog** (available for every gesture; existing keyboard ids reused, new ids marked ✎):

| Action id | Label | Good to map to | Notes |
| --- | --- | --- | --- |
| `nothing` ✎ | Nothing | any | Click does nothing; left-drag still moves the window. |
| `play-pause` | Play / Pause | Left click, middle, wheel | |
| `toggle-fullscreen` | Toggle fullscreen | Double-click, left | In mini it restores the window (like `F`). |
| `volume-up` / `volume-down` | Volume up / Volume down | Wheel up / down | 5 % steps, same as ↑/↓. |
| `toggle-mute` | Mute / Unmute | Right, middle | |
| `cycle-subtitles` | Cycle subtitles | Right, middle, wheel | Same as `C`. |
| `subtitles-panel` ✎ | Subtitles panel | Right | Open/toggle the Subtitles tab. |
| `playback-panel` ✎ | Playback panel | Right | Open/toggle the Playback tab (audio, speed, seek, screenshots). |
| `chapters-panel` ✎ | Chapters panel | Right | Only when the file has chapters. |
| `playlist-panel` ✎ | Playlist panel | Right | TV episodes (E4). |
| `show-shortcuts` | Shortcuts panel | Right | Open/toggle the Shortcuts tab (E3). |
| `next-episode` / `prev-episode` ✎ | Next / Previous episode | Back / forward buttons, right, wheel | TV with a downloaded target (E5); otherwise the OSD says so. |
| `seek-back-5` / `seek-forward-5` | Back / Forward 5 s | wheel | |
| `seek-back-10` / `seek-forward-10` | Back / Forward 10 s | right, wheel | |
| `stop` | Stop (back to the start) | right, middle | Same as the Stop button. |

- **Storage:** `AppSettings.player_mouse_buttons` (`BTreeMap<String, String>`), settings key `player_mouse_buttons`; keys = gestures (`left`, `double`, `right`, `middle`, `back`, `forward`, `wheel-up`, `wheel-down`), values = action ids. Full mapping with defaults; Rust `sanitize_player_mouse_buttons` drops unknown gestures/actions → default. Saved with the normal Settings save; the open player refreshes on `settings-changed` (like `player_shortcuts`).
- **Detection (`player.rs`, extend `spawn_pointer_watcher`):**
  - **Buttons** (polled via `GetAsyncKeyState`, 50 ms or 25 ms so quick clicks are never missed): `VK_LBUTTON`, `VK_RBUTTON`, `VK_MBUTTON`, `VK_XBUTTON1`, `VK_XBUTTON2`. Track press position/time per button over the host (the parked 1×1 host never matches).
  - **Left:** press is recorded instead of dragging at once; moving > ~4–5 px while held calls `start_window_drag()` and marks the gesture as a drag (no click). Release under the threshold → click. **Other buttons** never drag; release over the host under the threshold → their click (fire at once; no double-click semantics for them).
  - **Double click:** a second left click within `GetDoubleClickTime()` and near the same point → `double`. Single-click latency: when `double` is bound to anything other than `nothing`, defer `left` by the double-click time so a double click never also fires Play/Pause; when `double` is `nothing`, emit `left` immediately. Pure gesture state machine (press/move/release/double → Left / Double / Right / Middle / Back / Forward / Drag / None) with Rust unit tests.
  - **Wheel:** `WM_MOUSEWHEEL` cannot be polled → install a low-level mouse hook (`SetWindowsHookExW(WH_MOUSE_LL)`) on the watcher thread with a `GetMessage` loop; installed with the session, removed on teardown. Count a wheel message only when its cursor is over the host and the player window is foreground; accumulate high-resolution deltas and emit one notch per `WHEEL_DELTA` (120). Pure accumulator function with a Rust test.
  - Emit `player://mouse-action` with `{ gesture: "left" | "double" | "right" | "middle" | "back" | "forward" | "wheel-up" | "wheel-down" }` to the `"player"` window only. Pointer handling over header/footer/panels stays in JS (`App.tsx`'s main-window back/forward mouse handling is untouched — the player window is separate).
- **Dispatch (frontend).** `src/lib/player/shortcuts.ts` (or new `mouse.ts`) gains `PLAYER_MOUSE_GESTURES`, `PLAYER_MOUSE_ACTIONS`, `PLAYER_MOUSE_DEFAULTS`, `resolveMouseKeymap(overrides)`; covered by `check:shortcuts`. `PlayerWindow` listens to `player://mouse-action`, maps gesture → action id and calls the **same `runShortcutRef` runner** as the keyboard (extended with the ✎ panel/episode actions). Guards like keys: ignored while a picker is open; only when a file is loaded or ended; in mini, panel actions do nothing and fullscreen restores the window; Next/Previous with no target shows an OSD.
- **Settings UI:** under the remap list in Settings → Library & Playback, a **Mouse & wheel** card (new `PlayerMouseSettings.tsx`): one row per gesture with a `Select` of the shared action catalog (options grouped: Playback · Panels · Episodes · Seek · Nothing) and a per-row reset; saved with the normal debounced Settings save. The Shortcuts panel (E3) shows a **Mouse & wheel** section listing every gesture and its current action.
- **OSD:** every mouse/wheel action that changes state shows the top-left OSD (E2) — "Play"/"Pause", "Volume 65%", "Muted", "Fullscreen", "+5 s", "Subtitles: English", "Next episode", "No next episode on disk". Panel toggles need none (the panel itself is the feedback).
- **Gate:** `npm run build`, `cargo check`, `cargo test --lib` (gesture state-machine + wheel accumulator tests), `npm run check:shortcuts` (extended for the mouse catalog/defaults/mapping). **[you]:** left click play/pauses (after the double-click delay), a fast double-click toggles fullscreen without also pausing, press-drag still moves the window; right click does its action; wheel changes volume with the OSD; middle/side buttons fire if they exist on the mouse; remap each gesture and confirm the player follows live; "Nothing" disables that gesture while drag still works.

### E2 — Top-left OSD

**Goal:** one clear on-screen indicator for every action (keys, mouse, wheel, footer), shown **top-left** instead of the centered header pill.

- Move the D3 `osd` pill from the centre of the header strip to the **top-left of the header**, overlaying the header title area (the title dims while the OSD shows and returns when it fades). It stays inside the 48 px header because layout B has nothing over the video; in fullscreen with chrome hidden, `wake()` brings the header back for the OSD duration (1.8 s) and restarts the auto-hide timer.
- Same `role="status"`, re-keyed per message for a small fade/slide animation. Texts: existing ones ("Volume 72%", "Muted"/"Unmuted", "+5 s"/"−10 s"/"+1 min"/"−1 min", "Speed 1.25×", "Subtitle delay +0.5 s", "Audio: English · AAC · Stereo", "Next frame"/"Previous frame") plus new ones: "Play"/"Pause", "Fullscreen", "Playlist", "Next episode · S01E04", "No next episode on disk", "No previous episode on disk". Optional thin level bar under volume/mute messages.
- Footer notices for subtitle files/track text (control bar) stay as they are; the OSD is the transient action feedback.
- **Gate:** `npm run build`, `cargo check` (no Rust). **[you]:** trigger actions from keyboard (volume, seek, mute, speed, frame step), footer buttons, and mouse/wheel → the indicator appears top-left over the title area with the right text, fades out, title returns; it also appears in fullscreen when the chrome was hidden.

### E3 — Shortcuts in the side panel (no more full-stage overlay)

**Goal:** F1 / `?` no longer parks the video. Shortcuts become a docked panel (originally a tab of `PlayerSidePanel`; split into its own panel in Round 3).

- **Remove the overlay:** delete the full-stage `ShortcutSheet` dialog wrapper; `sheetOpen` no longer feeds `hideHost` / `stageVisible` (`PlayerWindow.tsx` ~357–358, 437) nor the `(sheetOpen && !mini)` render block (~2154); the host stays visible and keeps playing.
- **Panel tabs (superseded in Round 3 — each panel is standalone via `PlayerDockedPanel`):** `SidePanelTab = "subtitles" | "playback" | "playlist" | "shortcuts"` in `PlayerSidePanel.tsx`, in footer order: **Subtitles** (`Captions`) · **Playback** (`SlidersHorizontal`) · **Playlist** (`ListVideo`, E4) · **Shortcuts** (`Keyboard`). The tabpanel `aria-label` follows the active tab. `data-picker-bounds` and the `w-[22rem]` docked styling stay; Esc closes the panel; switching tabs keeps it open.
- **`ShortcutSheet.tsx` becomes the Shortcuts tab body:** the action list (label, hint, current `bindingLabel`, amber "Unbound") plus a **Mouse & wheel** section (E1) and a hint line ("Press F1 to toggle this panel · Esc to close"). No own header, close button or overlay.
- **`PlayerWindow` state:** `PlayerPanel = "subtitles" | "playback" | "chapters" | "playlist" | "shortcuts" | null`; `sidePanelOpen` covers subtitles, playback, playlist, shortcuts (and chapters as today) so the stage shrinks beside all of them. `show-shortcuts` (`F1`, `?`) calls `togglePanel("shortcuts")` — pressing it again closes the panel. Panels still don't open in mini.
- **Footer:** add an icon-only `Keyboard` button after Chapters ("Shortcuts panel - current keys (F1)") if the footer still fits at the 720 px minimum width; otherwise keep F1 / `?` and the panel tab only.
- **Gate:** `npm run build`, `cargo check` (no Rust change), `npm run check:shortcuts`. **[you]:** F1 opens Shortcuts in the right panel while the video stays visible and keeps playing; F1 again / Esc / X closes it; the list matches current remaps and mouse/wheel bindings; the footer button opens the same tab; `?` still works; all tabs switch without closing the panel.

### E4 — Playlist panel (TV episodes)

**Goal:** while an episode plays, open **Playlist** to see all episodes of that season — which is playing, which are watched, which are missing — and jump to any downloaded episode. Icon: `ListVideo` (taken over from Chapters, see E6).

- **Visibility:** the Playlist tab appears only for a tracked TV playable (`snap.playback.mediaItemId != null` with `season`/`episode`); hidden for movies, untracked files and streams without library context. If the loaded file stops qualifying while the tab is open, fall back to closing the panel.
- **Data (loaded once per `(mediaItemId, season)`, refreshed on `player://library-changed`):**
  - `api.getMediaDetail(mediaItemId)` → `item` (`tmdb_id`, `media_type`, `title`) + `files` (local files: `id`, `season`, `episode`, `episode_title`, `file_path`, `runtime`).
  - `api.getWatchedEpisodes(mediaItemId)` → tick set.
  - `api.getTmdbTvSeasons(tmdbId)` + `api.getTmdbTvSeasonEpisodes(tmdbId, season)` → full ordered season list (episode number, name, runtime, still) so missing episodes show as well.
  - Merge into rows in `src/lib/player/playlist.ts` (pure: `buildPlaylistRows(episodes, files, watched, current)`); if TMDB is unavailable, fall back to the local files of that season.
- **UI (revised in Round 3):** header row with a **season select** (custom `Select`; seasons from `getTmdbTvSeasons`, defaulting to the current episode's season) and "N of M watched". Rows: a leading icon slot (`Play` for the playing episode, `Eye` for watched), episode code + name, runtime; current row emerald highlight; **Not downloaded** (muted) with a **Find download** button. The old right-side "Now playing"/"Watched" text and `Check` icon were removed. On open, scroll the current episode into view.
- **Actions:** clicking an on-disk episode loads it into the same window/pane with the existing `loadPath(path, title, playbackContext)` (new `fileId`, `episodeTitle`, `runtime`, season/episode); cancel any end-of-episode countdown; the highlight moves. Clicking a watched episode is a normal rewatch (tracker starts at 0). **Find download** emits a new `player://open-episode-download { mediaItemId, season, episode }`; the main window focuses and runs the same jump-to-episode-download path the show page uses (`handleJumpToEpisodeDownload`).
- **Gate:** `npm run build`, `cargo check`, `npm run check:d3` (extended with `buildPlaylistRows` cases: watched flags, missing files, current highlight, season filtering) or a new `check:playlist` script. **[you]:** play a TV episode → Playlist shows that season, the current episode highlighted, watched ticks, missing episodes as "Not downloaded"; click another downloaded episode → it loads and the highlight moves; Find download focuses the main window on that episode's download options; switch seasons; a movie or untracked file hides the tab; after an episode completes, ticks/next-episode state refresh in the panel.

### E5 — Next / Previous episode and end-of-episode countdown

**Goal:** keep a TV binge going without leaving the player.

- **New key actions** in `PLAYER_ACTIONS` (13 → 15): `next-episode` (`KeyN`, "Next episode") and `prev-episode` (`Shift+KeyN`, "Previous episode"). Hints: "TV episodes only; uses the next/previous episode on disk". The Settings remap list picks them up automatically; update `check:shortcuts` assertions and the Shortcuts panel.
- **Resolver** (in `playlist.ts`): from `playback` + the show's files, next = next episode in series order (rest of the season, then the next season with local files); previous = the one before. A missing file for the next episode yields a target with `filePath: null` so the countdown card can offer "Not downloaded — Find download" instead of playing.
- **Next/Previous actions:** load the target episode with its full `PlaybackContext` (same `loadPath` path as E4); with no target, show the OSD ("No next episode on disk" / "No previous episode on disk").
- **End-of-episode countdown:**
  - Trigger when the current TV episode reaches the **completion tail** (`min(60 s, 10% of duration)`) or EOF, **only if** a next episode target exists and auto-advance has not been cancelled for this session. Movies, untracked files, last episodes and shows with nothing after show nothing.
  - UI: a small card inside the **footer strip** (bottom-right, same area as the completion toast — never over the native host) reading "Next episode in 10" + episode code/name + **Play now** + **Cancel**. Countdown default 10 s; runs while the file is loaded and stops on any manual load. **Play now** advances immediately; **Cancel** / Esc / loading another file stops it and disables auto-advance for the rest of that session. Rewatching an episode that has a next episode also counts.
  - The finished episode's completion (tick + Undo toast) is unchanged; the countdown is a separate layer so **Undo never fights auto-advance** — pressing Undo on the completion toast cancels the countdown.
  - On advance: the finished episode's tracker finishes/flushes, then `loadPath(nextPath, title, nextContext)` runs; the normal session start applies the next episode's resume point.
- **Pre-warm (optional, later if wanted):** start resolving the next stream URL early while in the tail. Local files need none.
- **Gate:** `npm run build`, `cargo check`, `npm run check:shortcuts` (updated counts), `npm run check:d3` (next/previous resolver cases). **[you]:** while a TV episode with a following downloaded episode plays, `N` loads it; `Shift+N` goes back; the last episode shows "No next episode on disk"; near the end of an episode (or on EOF) the countdown card appears in the footer strip with Play now / Cancel; doing nothing advances; Cancel and Undo both stop it; movies never show it; in mini-player the countdown still appears and advances.

### E6 — Header / footer button swap and icon swap

- **Fullscreen moves to the header:** remove the fullscreen toggle from `ControlBar`; the header's fullscreen button (next to the mini-player PiP button and the window controls; becomes Exit fullscreen in fullscreen) is the only entry point.
- **Open file moves to the footer as an icon:** remove the "Open file" button from the header; add an icon-only `FolderOpen` button in the footer, leftmost in the button row before Play/Stop, with tooltip "Open file".
- **Icon swap:** `ListVideo` now belongs to **Playlist** (panel tab E4 + footer Playlist button); **Chapters** uses `BookMarked` (footer button + `ChapterMenu` header).
- **Footer order:** Open file · Play/Pause · Stop · −10 s · +10 s · (spacer) · volume/mute · Subtitles · Playback · Playlist (TV only) · Chapters (when the file has chapters) · Shortcuts (only if it fits). Footer height stays 72 px; verify it still fits at the 720 px minimum window width — if not, drop the footer Shortcuts button first, then shorten the step-button gaps.
- **Gate:** `npm run build`, `cargo check`, `npm run check:shortcuts`, `check:d3`, `check:d4`. **[you]:** fullscreen toggles from the header only (footer has none); Open file sits in the footer as an icon and still opens a file; Chapters shows the new icon in the footer and panel; Playlist shows the `ListVideo` icon; the footer does not overflow at the minimum window width.

### Manual checks ([you], running dev app)

Builds, Rust tests and node checks all pass. These UI/runtime checks still need a human in the running dev app:

- [ ] **E1 (Round 2):** left click play/pauses immediately on release (no noticeable delay); a fast double-click also toggles fullscreen right after the first click; press-drag moves the window; right click runs its action; wheel changes volume with the OSD; middle/side buttons fire if present; mouse dropdown in Settings → Controls is the custom grouped menu (not the OS select) and remaps live; "Nothing" disables the gesture while drag still works.
- [ ] **E2 (Round 3; strip superseded by Round 4, OSD look superseded by Round 5.1):** OSD toasts (volume, speed, seek jump, subtitle delay, etc.) are drawn **over the video** by mpv as the compact rounded chip (white/10 border, white/8 fill, 12 px zinc-100 text) at the **top-left** and disappear after ~1.8 s; showing an OSD does not move/shrink the video and does not wake hidden fullscreen chrome; the mini bar shows only the episode title, and hidden fullscreen reappears with chrome.
- [ ] **Round 4 — overlay cards:** finish a TV episode → the **"Marked as watched"** toast (emerald border, `✓`, Undo / Log entry) appears stacked over the **bottom-right of the video** with no strip above the video and no video resize; clicking **Undo** / **Log entry** on the card runs that action, and clicking the card's text does nothing (does not pause or start a window drag). Near the end the **Next episode** countdown card sits below/with the toast at bottom-right and **Play now**, **Find download** (not downloaded) and **Cancel** all work; wheel over a card does not change volume; the cards stay anchored bottom-right when the window is resized, when a docked panel shrinks the stage, and in fullscreen (they hide when chrome is hidden and return with chrome); in the mini player the countdown still appears in the hover bar and advances.
- [ ] **Round 5 — overlay cards:** finish a movie or a TV episode → the completion card and (near the end, for TV) the **Next episode in N s** card sit **side by side** at the bottom-right, single compact row with inline dim meta; clicking the buttons works and clicking card text does nothing. **Log entry** appears only for a movie or the TV episode that finishes the show's last unwatched episode; a regular TV episode shows only **Undo** (meta `SxxExx · episodeTitle`), and rewatching an already finished episode shows no card.
- [ ] **Round 5.1 — overlay look, scale & fullscreen clearance:** cards look like the old compact Toast / NextEpisodeCard (subtle emerald border + translucent dark body + emerald `✓`, emerald-tinted pill buttons whose labels have even ~8 px padding on each side — **Play now** no longer has dead space on the right — and a ghost Cancel); cards keep the same CSS size as the window is resized and stack when too narrow. The top-left OSD is the old rounded chip (translucent white/8 fill, white/10 border, 12 px light text) and stays the same CSS size at 1000×700, 1600×900 and high DPI. **In fullscreen**, hovering the bottom 72 px shows the footer bar **below** the cards without covering them, and hovering the top 48 px shows the header bar **above** the OSD chip without covering it (neither the cards nor the OSD jump); moving away hides the bar again. Windowed mode is unchanged (cards at the bottom-right, OSD at top-left).
- [ ] **Round 5 — fullscreen chrome ([you], needs a live run):** enter fullscreen → the video fills the whole screen and does **not** shift or shrink; moving the pointer to the top 48 px shows **only** the header bar (transparent window above the video), moving to the bottom 72 px shows **only** the footer bar, and the middle of the screen shows neither; the bars are clickable (play/pause, seek, volume/mute, open file, panels, stop, mini, exit fullscreen, title link) without the click pausing the video or dragging the window; wheel over a bar does not change volume; resting the pointer on a bar keeps it steadily visible (no flashing), and moving the pointer out of the player window hides it; `Esc` cancels the countdown, else closes an open panel, else exits fullscreen; the fullscreen OSD says **Fullscreen** on entering and **Windowed** when leaving; opening a docked panel returns to the docked layout with DOM chrome and closing it returns to the overlay; the mini player has no overlay bars; closing the player leaves no stray chrome windows.
- [ ] **Round 4 — API Configuration:** Settings sidebar shows **API Configuration** (`KeyRound`) in place of AI Companion; that section contains both the custom TMDB API key (switch on/off, helper copy, link) and the optional Gemini API key (link, input, helper); Library & Playback no longer contains the TMDB key block and still has folder icons + default video player.
- [ ] **Round 4 — mood pill:** open a mood page (Light / Heavy / Intense / Curious / Uncategorized) → the header pill shows that mood's name and coloured icon; it still shows when a Library status filter was previously active; switching to Movies/Shows/All on a non-mood page restores the normal page pill.
- [ ] **E3 (Round 3, supersedes Round 2 tabs):** `F1`/`?` opens the Shortcuts docked panel while the video stays visible; the `PanelRightClose` button closes it; the button inside Shortcuts opens Settings → Controls and highlights the Controls section; panel headers match height/title size; Subtitles, Playback, Playlist, Chapters and Shortcuts each open as their own panel (no tabs), only one at a time, and footer buttons toggle the matching panel; Subtitles' sub-views show the Back row + "Find subtitles"/"Subtitle style" in the header; Esc closes; list matches remaps and mouse bindings.
- [ ] **Settings cleanup (Round 3):** Settings → Controls shows two plain sections — **Player Shortcuts** then **Player Mouse & Wheel** — with no outer "Player Controls" title, no outer card and no nested box; all borders/dividers there, in Subtitle Style, and on the Stremio add-on rows are the same muted subtle tone as the rest of Settings (no near-white borders).
- [ ] **Controls / chrome (Round 2):** Settings sidebar has a Controls section with keyboard + mouse cards and softened borders; the mouse copy no longer mentions a wait; subtitle preview has no border; Stremio addon rows are softer; Open file sits after +10 s in the footer; Library status/priority/tier pages show their filter name + icon in the header pill regardless of Movies/Shows/All; Stats and Lists use the sticky full-bleed toolbar row (Stats select left-aligned, stable width).
- [ ] **E4 (Round 3, supersedes Round 2 ticks):** TV episode → Playlist opens its own docked panel; the season dropdown is the app's custom `Select` (dark styled, not the OS menu) and switching seasons reloads rows; the playing episode shows the filled emerald `Play` icon on the left, watched episodes show a left `Eye` icon (including watched but not-downloaded rows), no "Now playing"/"Watched" text or `Check` icon appears; Not downloaded rows keep Find download (focuses the main window on that episode's download options); clicking another downloaded episode loads it and moves the `Play` icon; movies/untracked hide the Playlist button/panel; ticks refresh after completion.
- [ ] **E5:** `N` / `Shift+N` load next / previous episode; last episode shows "No next episode on disk"; countdown card appears in the footer strip near the end / on EOF with Play now / Cancel / Find download; doing nothing advances; Cancel and Undo both stop it; movies never show it; mini player still shows and advances.
- [ ] **E6:** fullscreen toggles from the header only; Open file sits in the footer as an icon and still opens a file; Chapters has the new icon in footer and panel; Playlist uses `ListVideo`; footer does not overflow at the 720 px minimum width.
- [ ] **F1:** every sidebar page shows its name pill in the header; opening a title / person / list replaces it; Back returns to the page pill; Movies/Shows label follows the media-type filter.
- [ ] **F2:** Lists and Stats each show one bordered toolbar with no duplicate heading; controls still work; the toolbar wraps cleanly at narrow widths.

### Follow-ups (not part of E, ordered by value)

- **Diary icon parity with Musubi:** `CalendarDays` is now used in the sidebar (F1); check the Diary view header if it ever gets its own heading. (Stats is `BarChart3` in both.)
- **Split `MediaDetailView.tsx`** (~4,900 lines) into focused components (header, tabs, episodes section, files, screenshots tab, entries, lists, subtitles) — no behaviour change.
- Version bump / tag: `0.2.17`, tag `v0.2.17` (previous: `0.2.16`, tag `v0.2.16`).

---

## 5. Phase F — App header & page chrome (shipped — compact ledger in §2)

### F1 — Current page name in the header

- The main-window header (`App.tsx` ~2815–2992) already shows a pill for the active title, person or list (`.rounded-lg border bg-[hsl(var(--card))]/70 px-3 py-1.5` with icon + label). Add a **page pill** in the same style, with the page's sidebar icon + name, for every top-level page when no title/person/list pill is showing: Home · Discover · Notifying · Downloads · Settings · Library · Movies · Shows · Directors · Diary · Entries · Lists · Stats.
- Derive the label from `tab` + `mediaTypeFilter`: `library` → "Movies" / "Shows" when that filter is active, else "Library"; every other tab uses its sidebar label and icon. Place it right after Back / Forward / Refresh, before the filter groups; the title / person / list pill replaces the page pill whenever one is active (existing priority unchanged).
- No behaviour change elsewhere. Gate: build, `cargo check`, node checks. **[you]:** visit every sidebar page → header shows its name pill; open a title / person / list → that pill replaces the page pill; back returns to the page pill.

### F2 — Lists and Stats: drop the page heading, use a bordered toolbar row

- **Stats** (`StatsView.tsx` ~143–162): remove the `<h1><BarChart3/> Stats</h1>` + description; the timeframe `Select` stays, in a slim toolbar row with a bottom border (`border-b border-[hsl(var(--border))]`) — the name already lives in the header pill. Content starts under it.
- **Lists** (`ListsView.tsx` ~122–195): remove the `<h1>Lists</h1>` + description; merge the actions (Import to List · New List dropdown) and filters (search, All / Titles / Artists / Ranked tabs) into one bordered toolbar row above the grid (wraps on narrow widths).
- Only Lists and Stats are top-level pages with their own page heading; detail pages (title, person, list detail) keep their hero content.
- Gate: build, `cargo check`, node checks. **[you]:** Stats and Lists each have one bordered toolbar with no duplicate heading; their controls still work; the toolbar wraps cleanly at narrow widths.

---

## 6. Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| WebView2 / host z-order | Layout B settled in A5; panels dock beside the stage, DOM overlays live in header/footer strips, and OSD toasts are drawn by mpv (`osd-overlay`) over the video |
| mpv or pipe lifecycle bugs (zombies, stale pipe) | Single owner in `PlayerState`, kill on close/exit, unique pipe per spawn, A3/A8 gates |
| Installer size & GPL | mpv is a separate process, licence shipped, external players remain an option |
| Auto-completion surprises | End tail or EOF only, 60 s minimum, once per session, Undo never moves playback |
| Progress write frequency | 5 s heartbeat + immediate on state change, single upsert |
| Mouse click vs window drag conflict | Rust gesture state machine: drag starts only after the movement threshold; double-click delay only when a double-click action is bound |
| Low-level mouse hook | Installed only while the player session is attached, filters to the host rect + foreground player window, removed on teardown; buttons still work via polling without it |
| Auto-advance surprises | Countdown card is cancellable, per-session, cancelled by Undo; never for movies/unmatched files |
| Footer overflow after new buttons | Check at the 720 px minimum width; footer Shortcuts button is the first thing to drop |

## 7. Decisions (settled)

- **Engine:** bundled `mpv.exe`, embedded via `--wid` + named-pipe IPC; dedicated Watchflow player window.
- **Layout B:** opaque window, native host above the webview inside the stage rect, chrome around it.
- **Status labels:** `in_progress` = **Active** globally; title-page `StatusMenu` shows **Watching** for Movies/TV.
- **The episode-progression card is Next Episode**; Up Next is the planned priority only.
- **"Mark Completed" on TV ticks the remaining episodes**; X clears only the bookmark; home shelf = Continue Watching · Next Episode · Continue Rewatching.
- **Playing never changes status**; only ticking a previously unticked playable does.
- **One shared action catalog for all mouse gestures and wheel directions** (same options for every button).
- **Phase E defaults:** Left = Play/Pause, Double-click = Fullscreen, Right = Playback panel, Middle / Back / Forward = Nothing, Wheel up/down = Volume up/down; end-of-episode countdown = 10 s with Play now / Cancel; OSD is a compact top-left rounded chip over the video via mpv `osd-overlay` (Round 2's header-strip OSD and message-strip stage shift were replaced in Round 3; in Round 4 the completion toast and next-episode countdown also draw over the video as bottom-right mpv overlay cards and the message strip is gone; Round 5.1 restored the old rounded-chip OSD and compact card look with calibrated CSS-px scaling and fullscreen chrome clearance).
- **Buttons & icons:** fullscreen in the header, Open file as a footer icon; `ListVideo` = Playlist, `BookMarked` = Chapters.
- **Header shows the current page name** (same pill style as the title pill); Lists and Stats drop their page heading for a bordered toolbar row.
