<div align="center">
  <img src="public/icon.svg" alt="Watchflow logo" width="84" />
  <h1>Watchflow</h1>
  <p>A fast, local-first desktop media library explorer, watch tracker, and torrent client for Windows built with <strong>Tauri v2</strong>, <strong>React</strong>, <strong>TypeScript</strong>, <strong>Rust</strong>, and <strong>SQLite</strong>.</p>

  <p>
    <a href="https://github.com/ramizmortada/watchflow/releases"><img src="https://img.shields.io/github/v/release/ramizmortada/watchflow?label=release&color=06c86f" alt="Latest release" /></a>
    <a href="https://github.com/ramizmortada/watchflow/releases"><img src="https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Framizmortada%2Fwatchflow%2Fmain%2F.github%2Fbadges%2Finstaller-downloads.json" alt="Installer downloads" /></a>
    <img src="https://img.shields.io/badge/platform-Windows-0078D6?logo=windows&logoColor=white" alt="Platform: Windows" />
    <img src="https://img.shields.io/badge/built%20with-Tauri%20v2-24C8DB?logo=tauri&logoColor=white" alt="Built with Tauri v2" />
    <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT License" /></a>
  </p>
</div>

Watchflow indexes your local movie and TV show folders, fetches posters and metadata from TMDB, tracks what you watch with statuses, tiers, episode progress, a dated diary, and reviews, downloads and streams torrents natively with a built-in engine, and includes an optional Gemini-powered **AI Companion** sidebar for mood-based recommendations.

![Watchflow](public/preview-v2.png)

## Features

- **Local Library Indexing**: Recursively scans Movie and TV Show folders, parses titles, years, seasons, episodes, and resolutions, skips incomplete transfers, and watches folders for completed files.
- **TMDB Metadata & Posters**: Fetches posters, backdrops, cast, directors, genres, ratings, and runtimes, with manual **Fix Match** and **Change Poster** controls.
- **Watch Tracking & Tiers**: Organizes every title by status (*Planned*, *Watching*, *Completed*, *On Hold*, *Dropped*, *Untracked*), planned priority (*Up Next*, *High Priority*, *Someday*), and tier rating (*Favorite*, *Loved*, *Liked*, *Mixed*, *Disliked*, *Unrated*), plus favorites and optional mood categories. Tracks TV progress episode by episode (mark an episode or a whole season watched, jump to the next episode) with faceted sidebar counts.
- **Diary & Entries**: **Log or Review** any movie or show with a date (day, month, or year precision), rewatch flag, status, tier, and optional review text with spoiler handling. The **Diary** view shows your viewing timeline with month, type, tier, rewatch, and search filters; the **Entries** view lists every log, note, and review; each title page includes its own **Logs & Reviews** section.
- **Import & Export**: Import your history from **Musubi** (JSON/CSV), **Letterboxd** (CSV), or **Trakt.tv** (JSON/CSV) exports — including watched episodes — as either *Completed* or *Notifying*. Export your tracked Movies & Shows as Musubi-compatible JSON or CSV.
- **Windows Folder Icons**: Optionally saves `poster.jpg` and renders HD folder thumbnails (`poster.ico` + `desktop.ini`) in Windows Explorer.
- **Playback**: Detects installed players (VLC, PotPlayer, mpv, MPC-HC, MPC-BE) or opens videos with your system default player.
- **Built-in Torrent Engine & Streaming**: Downloads and streams torrents natively using an embedded `librqbit` engine with persistent resume state, pause/resume/delete, **Force Recheck**, **Set Location**, Low/Medium/High traffic speed presets, system tray background downloading, card and customizable table views, and direct HTTP range streaming. Completed downloads are indexed into the library automatically.
- **External `.torrent` & `magnet:` Handling**: Registers Watchflow as a Windows handler for `.torrent` files and `magnet:` links, opening the two-column **Add Download** dialog with file selection, folder presets, **Add & Start Download**, **Add Paused**, and **Stream Now**.
- **YTS, EZTV, APIBay & Torznab Search**: Searches YTS for movies and EZTV for TV shows (with automatic fallback mirrors), plus APIBay and optional Prowlarr/Jackett Torznab indexers across both, with CAM/TS filtering and provider, season, episode, genre, and year filters.
- **Discover, Directors & Unified Title Pages**: Browse TMDB movies and TV shows with **Storage** filters (*On Disk*, *Not on Disk*, *In Downloads*, *Notifying*) and tracking-status filters, explore the **Directors** directory with cached profile avatars, open director filmographies, and view full season episode lists with **Play** for local files and **Download / Stream** for missing episodes.
- **Notifying & Subtitles**: Add unreleased movies or ongoing TV shows to your **Notifying** list to check availability across YTS and EZTV, get header bell and Windows toast alerts, choose a notification quality threshold, search and cache SubDL subtitles per title, and auto-download Primary/Secondary subtitles on download, stream, or open.
- **AI Companion Sidebar**: Optional Gemini-powered assistant that recommends what to watch from your local library based on your mood, with one-click *Copy Prompt* for external AI tools.
- **In-App Updates & Settings**: Auto-saves settings, organizes preferences in a dedicated sidebar layout, supports launching at Windows startup, and checks GitHub Releases via Tauri's updater plugin.

## Setup

1. **Add Media Folders**: Open **Settings** and add your Movie and/or TV Show folders.
2. **TMDB API Key** *(optional override)*: Watchflow fetches TMDB posters and metadata out of the box through its cached proxy. You can also paste your own free [TMDB v3 API key](https://www.themoviedb.org/settings/api) in Settings anytime.
3. **Video Player**: Leave as **System Default** or pick any detected player in Settings.
4. **Import Your History** *(optional)*: In **Settings → Import & Export**, bring in your Musubi, Letterboxd, or Trakt.tv data, or back up your Watchflow library as JSON/CSV.
5. **Subtitles & AI Companion** *(optional)*: Add a [SubDL API key](https://subdl.com/panel/api) for subtitle search/auto-download, and a Gemini API key for in-app AI recommendations.
6. **Search Providers** *(optional)*: Customize YTS/EZTV mirror URLs (built-in fallbacks are tried automatically) or connect a Torznab indexer in Settings (APIBay works out of the box).
7. **Video Thumbnails** *(optional)*: Having `ffmpeg` on your `PATH` enables automatic frame thumbnails for local video files.

## Development

```bash
npm install
npm run tauri dev
```

## Building & Releases

Push a `v*` tag (e.g. `v0.2.13`) to trigger the GitHub Actions release workflow in `.github/workflows/release.yml` (requires `TAURI_SIGNING_PRIVATE_KEY` configured in repository secrets).

## License

MIT. See [LICENSE](./LICENSE).

This product uses the TMDB API but is not endorsed or certified by TMDB.
