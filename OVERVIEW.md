# Watchflow Overview

Watchflow is a local-first Windows desktop media explorer and torrent client built with Tauri v2, React, TypeScript, Rust, and SQLite.

## Current Features

- **Local Library & Watcher**: Recursively indexes Movie and TV Show folders, parses titles, years, seasons, episodes, and resolutions, keeps incomplete downloads out of the library until finished, and watches folders for completed files.
- **TMDB Enrichment**: Fetches posters, backdrops, directors, cast, genres, runtimes, and ratings from TMDB, with manual **Fix Match** and **Change Poster** controls.
- **Watch & Mood Tracking**: Organizes titles by status (*To Watch*, *To Rewatch*, *Watching*, *Watched*, *Untracked*) and mood (*Light*, *Heavy*, *Intense*, *Curious*) with faceted sidebar and toolbar counts.
- **Search & Playback**: Instant `Ctrl+K` command search across titles, cast, and directors, plus one-click playback in VLC, PotPlayer, mpv, MPC-HC, MPC-BE, or the Windows default player.
- **Windows Folder Icons**: Optionally writes `poster.jpg` and renders HD folder thumbnails (`poster.ico` + `desktop.ini`) in Windows Explorer.
- **Built-in Torrent Engine & Streaming**: Downloads and streams torrents natively inside Watchflow using an embedded `librqbit` engine with persistent resume state, pause/resume/delete, **Force Recheck**, **Set Location**, Low/Medium/High traffic speed presets, system tray background downloads, customizable card and table views, direct HTTP range streaming, and automatic indexing into *Untracked* when downloads reach 100%.
- **External `.torrent` & `magnet:` Handling**: Registers Watchflow as a Windows handler for `.torrent` files and `magnet:` links (via single-instance and cold-start routing), opening the shared two-column **Add Download** dialog with file selection, folder presets, **Add & Start Download**, **Add Paused**, and **Stream Now**.
- **Discover, Directors & Unified Title Pages**: Browse trending or search Movies and TV Shows via TMDB, browse the **Directors** directory with cached profile avatars, open director filmography pages and unified title pages, view **Episodes** (with **Play** for local files and **Download / Stream** for missing episodes), and fetch non-CAM/TS torrents from YTS, EZTV, APIBay, and optional Torznab indexers with provider, season, and episode filters.
- **Notifying & Release Alerts**: Track unreleased movies or ongoing TV shows, check availability across YTS and EZTV, receive alerts in the header notification bell and Windows toast notifications, and optionally launch Watchflow at Windows startup.
- **SubDL Subtitle Lookup & Caching**: Configure Primary and Secondary subtitle languages in Settings, search SubDL with cached per-title results on disk, auto-download matching subtitles on download, stream, or library open, and load them automatically in your stream player.
- **Navigation & Session State**: Header Back, Forward, and Refresh controls with per-page scroll restoration and last-page memory across restarts.
- **AI Companion**: Optional Gemini-powered sidebar for mood-based recommendations from your local library.

## What's Next

- **Game & Program Metadata**: Fetch cover art and metadata for downloaded games and software (similar to TMDB enrichment for films and TV shows).
