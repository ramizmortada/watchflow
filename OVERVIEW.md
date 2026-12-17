# Watchflow Overview

Watchflow is a local-first Windows desktop media explorer built with Tauri v2, React, TypeScript, Rust, and SQLite.

## Current Features

- **Local Library & Watcher**: Recursively indexes Movie and TV Show folders, parses titles, years, seasons, episodes, and resolutions, and watches folders for new or removed files.
- **TMDB Enrichment**: Fetches posters, backdrops, directors, cast, genres, runtimes, and ratings from TMDB, with manual **Fix Match** and **Change Poster** controls.
- **Watch & Mood Tracking**: Organizes titles by status (*To Watch*, *To Rewatch*, *Watching*, *Watched*, *Untracked*) and mood (*Light*, *Heavy*, *Intense*, *Curious*) with faceted sidebar and toolbar counts.
- **Search & Playback**: Instant `Ctrl+K` command search across titles, cast, and directors, plus one-click playback in VLC, PotPlayer, mpv, MPC-HC, MPC-BE, or the Windows default player.
- **Windows Folder Icons**: Optionally writes `poster.jpg` and renders HD folder thumbnails (`poster.ico` + `desktop.ini`) in Explorer.
- **qBittorrent Downloads**: Displays qBittorrent transfers as poster cards with TMDB metadata, durations, status/type filters (Movies, TV Shows, Games, Programs), right-click type overrides, granular removal, and automatic indexing into *Untracked* when downloads reach 100%.
- **YTS Film Search**: Searches YTS by title, genre, year, and relevance, highlights movies and exact qualities already in your library or queue, previews `.torrent` files before adding, and sends `.torrent` files directly to qBittorrent.
- **AI Companion**: Optional Gemini-powered sidebar for mood-based recommendations from your local library.

## What's Next

- **Release Alerts & Watchlist Notifications**: Search for specific upcoming or missing Movies and TV Shows, save them to a watch list, and notify when they become available to download on YTS (or configured indexers).
- **TV Show Torrent Search**: Extend in-app torrent search beyond YTS movies to support TV series and season packs (e.g., via qBittorrent search plugins or indexer feeds).
- **Game & Program Metadata**: Fetch cover art and metadata for downloaded games and software (similar to TMDB enrichment for films and TV shows).
- **Subtitle Lookup**: Check and download matching subtitles for library titles directly from the detail view.
