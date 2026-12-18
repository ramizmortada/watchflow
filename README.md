# Watchflow

A fast, local-first desktop media library explorer for Windows built with **Tauri v2**, **React**, **TypeScript**, and **Rust**.

Watchflow indexes your local movie and TV show folders, enriches them with posters, metadata, and ratings from TMDB, tracks watch progress, and includes **AI Companion** — an optional mood-based recommendation sidebar powered by Gemini.

![Watchflow](public/preview-v2.png)

## Features

- **Local Library Indexing**: Recursively scans Movie and TV Show folders, parses titles/years/seasons/episodes, and watches folders for new files.
- **TMDB Metadata & Posters**: Automatically fetches posters, backdrops, cast, directors, genres, ratings, and runtimes (with manual **Fix Match** and **Change Poster** support).
- **Windows Folder Icons**: Optionally applies downloaded posters as Windows folder icons (`poster.ico` + `desktop.ini`).
- **Device-Agnostic Playback**: Automatically detects installed players (VLC, PotPlayer, mpv, MPC-HC, MPC-BE) or opens files with your system default video player.
- **Watch Tracking**: Track *Watched*, *Up Next*, and *To Rewatch* across movies and individual TV episodes.
- **Downloads & Direct Streaming (qBittorrent)**: Monitor active, paused, queued, and completed torrents as poster cards with TMDB metadata, automatic library sync at 100%, and **Stream** support on releases and in-progress transfers using sequential download and a local piece-aware HTTP range server.
- **YTS, EZTV & qBittorrent Search**: Search YTS for films and EZTV plus enabled qBittorrent search plugins for TV episodes and season packs, with CAM/TS filtering, strict title/year matching, and provider, season, episode, genre, and year filters.
- **Discover, Director Pages & Unified Title Pages**: Browse TMDB movies and TV shows, open clickable **Director** filmography pages and **YTS** movie pages, manage active downloads or delete titles from the title page, view full season episode lists, and stream or download any release.
- **Notifying, Desktop Alerts & Subtitles**: Track unreleased movies or ongoing TV shows with header bell and Windows toast notifications, configure Primary and Secondary SubDL subtitle languages with auto-download on stream/download, and optionally launch at Windows startup.
- **Navigation & Session Restore**: Header Back, Forward, and Refresh buttons with scroll-position restoration and last-opened page memory across restarts.
- **AI Companion Sidebar**: Optional Gemini-powered assistant that recommends what to watch from your local library based on your mood (plus one-click *Copy Prompt* for any external AI).
- **In-App Updates & Auto-Save Settings**: Auto-saves configuration changes, checks GitHub Releases via Tauri's updater plugin, and includes support contact and PayPal donation links in Settings.

## Setup

1. **Add Media Folders**: Open **Settings** and add your Movies and/or TV Shows folders.
2. **TMDB API Key** *(recommended)*: Paste a free [TMDB v3 API key](https://www.themoviedb.org/settings/api) in Settings to fetch posters and metadata.
3. **Video Player**: Leave as **System Default** or pick any detected player in Settings.
4. **AI Companion** *(optional)*: Paste a Gemini API key in Settings to enable in-app AI recommendations.
5. **qBittorrent & YTS** *(optional)*: Enable Web User Interface in qBittorrent (`Tools → Options → Web UI`), then configure your WebUI URL and YTS mirror in Settings.
6. **Video Thumbnails** *(optional)*: Having `ffmpeg` available on your `PATH` enables automatic frame thumbnails for local video files.

## Development

```bash
npm install
npm run tauri dev
```

## Building & Releases

Push a `v*` tag (e.g. `v0.1.0`) to trigger the GitHub Actions release workflow in `.github/workflows/release.yml` (requires `TAURI_SIGNING_PRIVATE_KEY` configured in repository secrets).

## License

MIT — see [LICENSE](./LICENSE).
