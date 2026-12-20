# Watchflow

[![Installer downloads](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Framizmortada%2Fwatchflow%2Fmain%2F.github%2Fbadges%2Finstaller-downloads.json)](https://github.com/ramizmortada/watchflow/releases)

A fast, local-first desktop media library explorer and torrent client for Windows built with **Tauri v2**, **React**, **TypeScript**, and **Rust**.

Watchflow indexes your local movie and TV show folders, fetches posters and metadata from TMDB, tracks watch progress, downloads and streams torrents natively with a built-in engine, and includes an optional Gemini-powered **AI Companion** sidebar for mood-based recommendations.

![Watchflow](public/preview-v2.png)

## Features

- **Local Library Indexing**: Recursively scans Movie and TV Show folders, parses titles, years, seasons, episodes, and resolutions, skips incomplete transfers, and watches folders for completed files.
- **TMDB Metadata & Posters**: Fetches posters, backdrops, cast, directors, genres, ratings, and runtimes, with manual **Fix Match** and **Change Poster** controls.
- **Windows Folder Icons**: Optionally saves `poster.jpg` and renders HD folder thumbnails (`poster.ico` + `desktop.ini`) in Windows Explorer.
- **Playback**: Detects installed players (VLC, PotPlayer, mpv, MPC-HC, MPC-BE) or opens videos with your system default player.
- **Watch & Mood Tracking**: Organizes movies and TV episodes by status (*To Watch*, *To Rewatch*, *Watching*, *Watched*, *Untracked*) and mood (*Light*, *Heavy*, *Intense*, *Curious*), with `Ctrl+K` command search and table or card views.
- **Built-in Torrent Engine & Streaming**: Downloads and streams torrents natively using an embedded `librqbit` engine with persistent resume state, pause/resume/delete, **Force Recheck**, **Set Location**, Low/Medium/High traffic speed presets, system tray background downloading, card and customizable table views, and direct HTTP range streaming.
- **External `.torrent` & `magnet:` Handling**: Registers Watchflow as a Windows handler for `.torrent` files and `magnet:` links, opening the two-column **Add Download** dialog with file selection, folder presets, **Add & Start Download**, **Add Paused**, and **Stream Now**.
- **YTS, EZTV, APIBay & Torznab Search**: Searches YTS for movies, EZTV for TV shows, and APIBay (plus optional Prowlarr/Jackett Torznab indexers) across both, with CAM/TS filtering and provider, season, episode, genre, and year filters.
- **Discover & Directors**: Browse TMDB movies and TV shows, explore the **Directors** directory with cached profile avatars, open director filmographies, and view full season episode lists on unified title pages.
- **Notifying & Subtitles**: Track unreleased movies or ongoing TV shows with header bell and Windows toast alerts, search and cache SubDL subtitles per title, and auto-download Primary/Secondary subtitles on download, stream, or open.
- **AI Companion Sidebar**: Optional Gemini-powered assistant that recommends what to watch from your local library based on your mood, with one-click *Copy Prompt* for external AI tools.
- **In-App Updates & Settings**: Auto-saves settings, organizes preferences in a dedicated sidebar layout, supports launching at Windows startup, and checks GitHub Releases via Tauri's updater plugin.

## Setup

1. **Add Media Folders**: Open **Settings** and add your Movie and/or TV Show folders.
2. **TMDB API Key** *(optional override)*: Watchflow fetches TMDB posters and metadata out of the box through its cached proxy. You can also paste your own free [TMDB v3 API key](https://www.themoviedb.org/settings/api) in Settings anytime.
3. **Video Player**: Leave as **System Default** or pick any detected player in Settings.
4. **Subtitles & AI Companion** *(optional)*: Add a [SubDL API key](https://subdl.com/panel/api) for subtitle search/auto-download, and a Gemini API key for in-app AI recommendations.
5. **Search Providers** *(optional)*: Customize YTS/EZTV mirror URLs or connect a Torznab indexer in Settings (APIBay works out of the box).
6. **Video Thumbnails** *(optional)*: Having `ffmpeg` on your `PATH` enables automatic frame thumbnails for local video files.

## Development

```bash
npm install
npm run tauri dev
```

## Building & Releases

Push a `v*` tag (e.g. `v0.2.10`) to trigger the GitHub Actions release workflow in `.github/workflows/release.yml` (requires `TAURI_SIGNING_PRIVATE_KEY` configured in repository secrets).

## License

MIT. See [LICENSE](./LICENSE).

This product uses the TMDB API but is not endorsed or certified by TMDB.
