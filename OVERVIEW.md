# Watchflow Overview

Watchflow is a local-first Windows desktop media explorer built with Tauri v2, React, TypeScript, Rust, and SQLite.

## Current Features

- **Local Library & Watcher**: Recursively indexes Movie and TV Show folders, parses titles, years, seasons, episodes, and resolutions, skips active incomplete qBittorrent transfers, and watches folders for completed files.
- **TMDB Enrichment**: Fetches posters, backdrops, directors, cast, genres, runtimes, and ratings from TMDB, with manual **Fix Match** and **Change Poster** controls.
- **Watch & Mood Tracking**: Organizes titles by status (*To Watch*, *To Rewatch*, *Watching*, *Watched*, *Untracked*) and mood (*Light*, *Heavy*, *Intense*, *Curious*) with faceted sidebar and toolbar counts.
- **Search & Playback**: Instant `Ctrl+K` command search across titles, cast, and directors, plus one-click playback in VLC, PotPlayer, mpv, MPC-HC, MPC-BE, or the Windows default player.
- **Windows Folder Icons**: Optionally writes `poster.jpg` and renders HD folder thumbnails (`poster.ico` + `desktop.ini`) in Explorer.
- **qBittorrent Downloads & Streaming**: Displays qBittorrent transfers as poster cards with TMDB metadata, durations, status/type filters (Movies, TV Shows, Games, Programs), right-click type overrides, granular removal, and automatic indexing into *Untracked* when downloads reach 100%. Stream any release or in-progress torrent directly in PotPlayer, VLC, or mpv via sequential downloading and a local piece-aware HTTP range server while qBittorrent finishes the download in the background.
- **Discover, YTS & TV Show Search**: Browse trending or search Movies and TV Shows via TMDB, open dedicated **Director** filmography pages and unified **YTS** title pages, view **Episodes** (with **Play** for local files and **Download / Stream** for missing episodes), and fetch non-CAM/TS torrents from YTS, EZTV, and all enabled qBittorrent search plugins with provider, season, and episode filters.
- **Notifying & Release Alerts**: Track unreleased movies or ongoing TV shows, check availability progressively across YTS, EZTV, and qBittorrent plugins, receive alerts in the header notification bell and Windows toast notifications, and optionally launch Watchflow at Windows startup.
- **SubDL Subtitle Lookup & Auto-Download**: Configure Primary and Secondary subtitle languages in Settings, auto-download matching subtitles on download, stream, or library open, and load them automatically in your stream player.
- **Navigation & Session State**: Header Back, Forward, and Refresh controls with per-page scroll restoration and last-page memory across restarts.
- **AI Companion**: Optional Gemini-powered sidebar for mood-based recommendations from your local library.

## What's Next

- **Game & Program Metadata**: Fetch cover art and metadata for downloaded games and software (similar to TMDB enrichment for films and TV shows).
