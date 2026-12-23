use crate::models::{
    AddedEpisode, AppSettings, AutoCategorizeResult, CustomListDetail, CustomListItemView,
    CustomListPersonView, CustomListSummary, DiaryEntryItem, DiaryMonthOption, DiaryQuery,
    DiaryResponse, EntriesQuery, Entry, EpisodeRefInput, EpisodeSeed, FilterOptions,
    IgnoredPathItem, ImportEpisodeInput, LibraryStats, ListMembershipInfo, ListPersonInput, MediaDetail, MediaFile,
    MediaItem, MediaQuery, MoodUpdateItem, NextEpisodeCard, PausedPlayable,
    PlaybackCompletionOutcome, PlaybackProgress, PlaybackState, RewatchInfo, SaveEntryInput,
    SaveEntryResult, ScreenshotRecord, ShelfCard, ShelfShow, StatCountItem, StatsActivityBucket, TorrentMatch,
    TrackStatusOutcome, WantToDownloadItem, WatchedEpisode, WatchedFolder,
};
use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::{BTreeSet, HashMap};
use std::path::PathBuf;
use std::sync::Mutex;

pub fn classify_mood(genres: &[String], keywords: &[String]) -> &'static str {
    let mut light: i32 = 0;
    let mut heavy: i32 = 0;
    let mut intense: i32 = 0;
    let mut curious: i32 = 0;

    for kw in keywords {
        let k = kw.trim().to_lowercase();
        match k.as_str() {
            "sitcom" | "stand-up comedy" | "stand-up" | "feel-good" | "parody" | "spoof"
            | "slapstick" | "buddy comedy" | "romcom" => light += 4,
            "slow cinema" | "arthouse" | "social realism" | "melodrama" | "grief" | "tragedy"
            | "bereavement" => heavy += 4,
            "slasher" | "survival" | "disaster" | "psychological thriller" | "gore"
            | "home invasion" | "body horror" => intense += 4,
            "neo-noir" | "mockumentary" | "whodunit" | "conspiracy" | "legal drama"
            | "political thriller" | "detective" | "time loop" | "murder mystery" => curious += 4,
            _ => {}
        }
    }

    let gl_list: Vec<String> = genres.iter().map(|g| g.trim().to_lowercase()).collect();
    let has_comedy = gl_list.iter().any(|g| g == "comedy");
    let has_family = gl_list.iter().any(|g| g == "family");
    let has_animation = gl_list.iter().any(|g| g == "animation");
    let has_drama = gl_list.iter().any(|g| g == "drama");
    let has_romance = gl_list.iter().any(|g| g == "romance");
    let has_action = gl_list.iter().any(|g| g == "action");
    let has_horror = gl_list.iter().any(|g| g == "horror");
    let has_thriller = gl_list.iter().any(|g| g == "thriller");
    let has_crime = gl_list.iter().any(|g| g == "crime");
    let has_mystery = gl_list.iter().any(|g| g == "mystery");
    let has_scifi = gl_list
        .iter()
        .any(|g| g == "sci-fi" || g == "science fiction");
    let has_doc = gl_list.iter().any(|g| g == "documentary");
    let has_light_anchor = has_comedy || has_family || has_animation;

    for gl in &gl_list {
        match gl.as_str() {
            "comedy" | "family" | "musical" | "sitcom" | "stand-up" | "sports" | "sport" => {
                light += 2;
            }
            "animation" => {
                // Animation is Light unless paired with serious adult drama + action/horror
                light += if has_drama && (has_action || has_horror) { 1 } else { 2 };
            }
            "romance" => {
                light += if has_comedy { 2 } else { 1 };
            }
            "adventure" => {
                // Adventure is a scale/setting genre: Light only with Comedy/Family/Animation
                if has_light_anchor {
                    light += 1;
                } else if has_action {
                    intense += 1;
                } else if has_drama {
                    heavy += 1;
                }
            }
            "fantasy" => {
                if has_light_anchor {
                    light += 1;
                } else if has_drama {
                    heavy += 1;
                }
            }
            "music" => {
                // TMDB "Music" is often used for musician dramas unless paired with Comedy/Family/Animation
                if has_light_anchor {
                    light += 2;
                } else if has_drama {
                    heavy += 1;
                } else {
                    light += 1;
                }
            }
            "drama" => heavy += 1,
            "biography" | "history" | "war" | "melodrama" => heavy += 2,
            "horror" => intense += 5,
            "thriller" | "action" => intense += 2,
            "mystery" | "sci-fi" | "science fiction" | "documentary" => curious += 2,
            "crime" => {
                // Drama + Crime without investigative genres (Mystery/Thriller/Sci-Fi/Doc) leans Heavy
                if has_drama && !has_mystery && !has_thriller && !has_scifi && !has_doc {
                    heavy += 1;
                    curious += 1;
                } else {
                    curious += 2;
                }
            }
            _ => {}
        }
    }

    // Romantic dramas without comedy/thriller/mystery lean emotional/reflective
    if has_drama && has_romance && !has_comedy && intense == 0 && curious == 0 {
        return "heavy";
    }

    let scores = [
        ("light", light),
        ("heavy", heavy),
        ("intense", intense),
        ("curious", curious),
    ];
    let max_score = scores.iter().map(|(_, s)| *s).max().unwrap_or(0);
    if max_score == 0 {
        return "uncategorized";
    }

    let winners: Vec<&'static str> = scores
        .iter()
        .filter(|(_, s)| *s == max_score)
        .map(|(name, _)| *name)
        .collect();

    if winners.len() == 1 {
        winners[0]
    } else {
        // Action-comedies without thriller/horror lean Light
        if winners.contains(&"intense")
            && winners.contains(&"light")
            && has_comedy
            && !has_thriller
            && !has_horror
        {
            return "light";
        }
        // Comedy + Crime + Thriller without Mystery/Sci-Fi/Doc leans Intense
        if winners.contains(&"intense")
            && has_thriller
            && has_crime
            && !has_mystery
            && !has_scifi
            && !has_doc
        {
            return "intense";
        }
        for preferred in ["curious", "intense", "heavy", "light"] {
            if winners.contains(&preferred) {
                return preferred;
            }
        }
        "uncategorized"
    }
}

pub fn normalize_genres(raw: Vec<String>) -> Vec<String> {
    let mut out = Vec::new();
    for g in raw {
        let parts: &[&str] = match g.trim() {
            "Action & Adventure" => &["Action", "Adventure"],
            "Sci-Fi & Fantasy" => &["Sci-Fi", "Fantasy"],
            "Science Fiction" => &["Sci-Fi"],
            "War & Politics" => &["War", "Politics"],
            other => {
                if !other.is_empty() && !out.iter().any(|x| x == other) {
                    out.push(other.to_string());
                }
                continue;
            }
        };
        for p in parts {
            if !out.iter().any(|x| x == p) {
                out.push((*p).to_string());
            }
        }
    }
    out
}

pub fn next_completed_at(
    prev_status: &str,
    next_status: &str,
    prev_completed_at: Option<&str>,
    now: &str,
) -> Option<String> {
    if next_status != "completed" {
        return None;
    }
    if prev_status != "completed" {
        return Some(now.to_string());
    }
    prev_completed_at
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .or_else(|| Some(now.to_string()))
}

pub fn legacy_status_to_tracker(watch_status: &str) -> (&'static str, bool) {
    match watch_status {
        "to_watch" | "plan_to_watch" | "unwatched" | "up_next" => ("planned", true),
        "watching" => ("in_progress", false),
        "watched" => ("completed", false),
        "rewatch" => ("completed", true),
        _ => ("none", false),
    }
}

pub fn tracker_to_legacy_status(track_status: &str, want_to_watch: bool) -> &'static str {
    match track_status {
        "in_progress" => "watching",
        "completed" if want_to_watch => "rewatch",
        "completed" => "watched",
        "planned" => "to_watch",
        _ if want_to_watch => "to_watch",
        _ => "untracked",
    }
}

// --- Playback progress (built-in player, plan §1.7 / §1.8) ---

/// Resume is not offered below this position.
pub const RESUME_MIN_POSITION_MS: i64 = 15_000;
/// A saved position inside the last minute of the playable counts as finished.
pub const RESUME_TAIL_MS: i64 = 60_000;
/// Playables shorter than this never count as completed from playback.
#[allow(dead_code)] // consumed by completion handling in B3/B4
pub const COMPLETION_MIN_DURATION_MS: f64 = 60_000.0;
/// Tail of the playable that counts as completed (last minute).
#[allow(dead_code)] // consumed by completion handling in B3/B4
pub const COMPLETION_TAIL_MS: f64 = 60_000.0;
/// For playables only just over the 60 s minimum, the tail is this share of
/// the duration instead of a full minute.
#[allow(dead_code)] // consumed by completion handling in B3/B4
pub const COMPLETION_TAIL_RATIO: f64 = 0.10;

/// Where a new playback session should start for `row` (plan §1.7).
///
/// `0` when there is no row, the row is finished (`finished_at` set), the saved
/// position is below 15 s, or the position lies inside the last 60 s of the
/// playable. `duration_ms` is the duration known for the playable now; when it
/// is not known, the duration saved on the row is used.
pub fn resume_position(row: Option<&PlaybackProgress>, duration_ms: Option<i64>) -> i64 {
    let Some(row) = row else {
        return 0;
    };
    if row.finished_at.is_some() {
        return 0;
    }
    if row.position_ms < RESUME_MIN_POSITION_MS {
        return 0;
    }
    let duration = duration_ms
        .filter(|d| *d > 0)
        .or_else(|| row.duration_ms.filter(|d| *d > 0));
    if let Some(duration) = duration {
        if row.position_ms > duration - RESUME_TAIL_MS {
            return 0;
        }
    }
    row.position_ms
}

/// Whether a saved position of an unfinished playable is a resumable paused
/// bookmark (same threshold as `resume_position`: >= 15 s and not inside the
/// last 60 s of the playable). Used by the home shelf and play buttons.
pub fn is_resumable_position(position_ms: i64, duration_ms: Option<i64>) -> bool {
    if position_ms < RESUME_MIN_POSITION_MS {
        return false;
    }
    match duration_ms.filter(|d| *d > 0) {
        Some(duration) => position_ms <= duration - RESUME_TAIL_MS,
        None => true,
    }
}

/// Picks the Next Episode of a show (plan 1.4) from its episode list and
/// watched ticks `(season_number, episode_number, watched_at)`.
///
/// The anchor is the ticked episode with the latest `watched_at` (ties: the
/// later one in series order; rewatches never move it because they add no
/// tick). Next is the first unticked episode after the anchor in series order,
/// falling back to the first unticked episode before it (gap filling). With
/// no ticked episode the first episode is next. `None` when the list is empty
/// or every episode is ticked (Nothing left to suggest / Completed).
pub fn pick_next_episode(
    seeds: &[EpisodeSeed],
    watched: &[(i32, i32, String)],
) -> Option<EpisodeSeed> {
    if seeds.is_empty() {
        return None;
    }
    let mut ordered: Vec<&EpisodeSeed> = seeds.iter().collect();
    ordered.sort_by_key(|s| (s.season_number, s.episode_number));
    ordered.dedup_by_key(|s| (s.season_number, s.episode_number));
    let watched_set: std::collections::HashSet<(i32, i32)> = watched
        .iter()
        .map(|(season, episode, _)| (*season, *episode))
        .collect();
    let first_unticked =
        |after: Option<(i32, i32)>, before: bool| -> Option<EpisodeSeed> {
            ordered
                .iter()
                .find(|s| {
                    let order = (s.season_number, s.episode_number);
                    let in_range = match after {
                        Some(anchor) if before => order < anchor,
                        Some(anchor) => order > anchor,
                        None => true,
                    };
                    in_range && !watched_set.contains(&order)
                })
                .map(|s| (*s).clone())
        };
    if ordered
        .iter()
        .all(|s| watched_set.contains(&(s.season_number, s.episode_number)))
    {
        return None;
    }
    let anchor = watched
        .iter()
        .max_by(|a, b| a.2.cmp(&b.2).then_with(|| (a.0, a.1).cmp(&(b.0, b.1))));
    let Some((anchor_season, anchor_episode, _)) = anchor else {
        return first_unticked(None, false);
    };
    let anchor_order = (*anchor_season, *anchor_episode);
    first_unticked(Some(anchor_order), false).or_else(|| first_unticked(Some(anchor_order), true))
}

/// Attaches the newest resumable paused bookmark to each item, plus the local
/// file that bookmark would resume (plan 1.6 / 1.9: Play buttons, episode
/// progress bars).
fn attach_paused(conn: &Connection, items: &mut [MediaItem]) -> Result<(), String> {
    if items.is_empty() {
        return Ok(());
    }
    let mut newest: std::collections::HashMap<i64, (i32, i32, i64, Option<i64>)> =
        std::collections::HashMap::new();
    {
        let mut stmt = conn
            .prepare_cached(
                "SELECT media_item_id, season_number, episode_number, position_ms, duration_ms, finished_at
                 FROM playback_progress
                 ORDER BY updated_at DESC, rowid DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, i32>(1)?,
                    r.get::<_, i32>(2)?,
                    r.get::<_, i64>(3)?,
                    r.get::<_, Option<i64>>(4)?,
                    r.get::<_, Option<String>>(5)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        for row in rows {
            let (media_id, season, episode, position_ms, duration_ms, finished_at) =
                row.map_err(|e| e.to_string())?;
            if finished_at.is_some() || !is_resumable_position(position_ms, duration_ms) {
                continue;
            }
            newest
                .entry(media_id)
                .or_insert((season, episode, position_ms, duration_ms));
        }
    }
    for item in items.iter_mut() {
        let Some(&(season, episode, position_ms, duration_ms)) = newest.get(&item.id) else {
            continue;
        };
        let file_path: Option<String> = if item.media_type == "tv" {
            conn.query_row(
                "SELECT file_path FROM media_files
                 WHERE media_item_id = ?1 AND season = ?2 AND episode = ?3
                 ORDER BY id LIMIT 1",
                params![item.id, season, episode],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
        } else {
            item.primary_file_path.clone()
        };
        item.paused = Some(PausedPlayable {
            season_number: season,
            episode_number: episode,
            position_ms,
            duration_ms,
            file_path,
        });
    }
    Ok(())
}

/// Whether a playback observation counts as completed (rule R3): duration is
/// known and at least 60 s, and either EOF was reached or the position is in
/// the very end of the playable — its last minute (or last 10 % when the
/// playable is only a little over 60 s long). Seeking into that tail counts.
#[allow(dead_code)] // consumed by completion handling in B3/B4
pub fn is_completion(position_ms: f64, duration_ms: Option<f64>, eof: bool) -> bool {
    let Some(duration) = duration_ms.filter(|d| d.is_finite() && *d >= COMPLETION_MIN_DURATION_MS)
    else {
        return false;
    };
    if eof {
        return true;
    }
    let tail = COMPLETION_TAIL_MS.min(duration * COMPLETION_TAIL_RATIO);
    position_ms.is_finite() && position_ms >= duration - tail
}

/// Watches one playback session so completion is reported at most once (R3).
#[allow(dead_code)] // consumed by completion handling in B3/B4
#[derive(Debug, Default)]
pub struct CompletionTracker {
    completed: bool,
}

#[allow(dead_code)] // consumed by completion handling in B3/B4
impl CompletionTracker {
    /// Feeds a player observation; returns true only the first time this
    /// session reaches completion.
    pub fn observe(&mut self, position_ms: f64, duration_ms: Option<f64>, eof: bool) -> bool {
        if self.completed || !is_completion(position_ms, duration_ms, eof) {
            return false;
        }
        self.completed = true;
        true
    }

    pub fn completed(&self) -> bool {
        self.completed
    }
}

/// Resume-point table (plan §1.8), applied on every open like the rest of the
/// schema so existing databases gain it without a separate migration step.
const PLAYBACK_PROGRESS_SQL: &str = "
CREATE TABLE IF NOT EXISTS playback_progress (
    media_item_id   INTEGER NOT NULL,
    season_number   INTEGER NOT NULL DEFAULT 0,
    episode_number  INTEGER NOT NULL DEFAULT 0,
    position_ms     INTEGER NOT NULL DEFAULT 0,
    duration_ms     INTEGER,
    watch_seconds   INTEGER NOT NULL DEFAULT 0,
    finished_at     TEXT,
    updated_at      TEXT NOT NULL,
    PRIMARY KEY (media_item_id, season_number, episode_number),
    FOREIGN KEY (media_item_id) REFERENCES media_items(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_playback_progress_updated ON playback_progress(updated_at DESC);
";

/// Subtitle preferences per playable (plan §1.8): the subtitle delay (C4) and
/// room for the remembered subtitle / audio track choices. Keyed by the
/// playable's file (`file_key`: lowercased video path or stream hash; see
/// `playable_file_key` in `lib.rs`). Applied on every open like the rest of
/// the schema.
const SUBTITLE_PREFS_SQL: &str = "
CREATE TABLE IF NOT EXISTS subtitle_prefs (
    file_key     TEXT PRIMARY KEY,
    delay_ms     INTEGER NOT NULL DEFAULT 0,
    sub_track    TEXT,
    audio_track  TEXT
);
";

/// Video screenshots taken in the built-in player (D6), listed in the title
/// page's Screenshots tab. `media_item_id` is nullable so a screenshot of an
/// untracked file / stream still gets a row; deleting a title removes its rows.
const SCREENSHOTS_SQL: &str = "
CREATE TABLE IF NOT EXISTS screenshots (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    media_item_id INTEGER,
    file_path     TEXT NOT NULL,
    position_ms   INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT NOT NULL,
    source_path   TEXT,
    season        INTEGER,
    episode       INTEGER,
    file_id       INTEGER,
    episode_title TEXT,
    runtime       INTEGER,
    FOREIGN KEY (media_item_id) REFERENCES media_items(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_screenshots_media ON screenshots(media_item_id, created_at DESC);
";

/// Trims a screenshot folder path and drops control characters (D6). Empty
/// means the default title folder beside the video (D8).
fn normalize_screenshot_dir(raw: &str) -> String {
    raw.chars()
        .filter(|c| !c.is_control())
        .take(1024)
        .collect::<String>()
        .trim()
        .to_string()
}

/// Largest subtitle delay accepted either way (one minute), in milliseconds.
pub const SUBTITLE_DELAY_MAX_MS: i64 = 60_000;

pub fn prune_untracked_orphans(conn: &Connection) -> Result<usize, String> {
    conn.execute(
        "DELETE FROM media_items
         WHERE id NOT IN (SELECT DISTINCT media_item_id FROM media_files)
           AND track_status = 'none'
           AND want_to_watch = 0
           AND is_favorite = 0
           AND tier IS NULL
           AND id NOT IN (SELECT DISTINCT media_item_id FROM custom_list_items)
           AND id NOT IN (SELECT DISTINCT media_item_id FROM watched_episodes)
           AND id NOT IN (SELECT DISTINCT media_item_id FROM entries)",
        [],
    )
    .map_err(|e| e.to_string())
}

pub fn derive_entry_kind(body: Option<&str>, tier: Option<&str>, is_review: bool) -> &'static str {
    let has_text = body.map(|b| !b.trim().is_empty()).unwrap_or(false);
    if has_text && (is_review || tier.map(|t| !t.trim().is_empty()).unwrap_or(false)) {
        "review"
    } else if has_text {
        "note"
    } else {
        "log"
    }
}

fn format_month_label(ym: &str) -> String {
    if ym.len() < 7 {
        return ym.to_string();
    }
    let year = &ym[0..4];
    let month_name = match &ym[5..7] {
        "01" => "January",
        "02" => "February",
        "03" => "March",
        "04" => "April",
        "05" => "May",
        "06" => "June",
        "07" => "July",
        "08" => "August",
        "09" => "September",
        "10" => "October",
        "11" => "November",
        "12" => "December",
        _ => return ym.to_string(),
    };
    format!("{} {}", month_name, year)
}

pub fn is_derived_untracked(
    file_count: i64,
    track_status: &str,
    want_to_watch: bool,
    is_favorite: bool,
    tier: Option<&str>,
) -> bool {
    file_count > 0
        && track_status == "none"
        && !want_to_watch
        && !is_favorite
        && tier.map(|t| t.trim().is_empty()).unwrap_or(true)
}

/// Which path asked for a status change. Only `User` paths (status menu, bulk,
/// command search, entry sync, manual completion) backfill missing TV episodes
/// when the target is Completed; recompute must leave ticks alone.
#[derive(Clone, Copy, PartialEq, Eq)]
enum TrackStatusSource {
    User,
    Recompute,
}

/// How `apply_track_status` should set `media_items.last_watched_at`.
enum LastWatchedRule<'a> {
    /// Set it to this timestamp.
    Set(&'a str),
    /// Clear it (Planned / Untracked).
    Clear,
    /// Leave the stored value alone (On Hold / Dropped).
    Keep,
    /// Use the given timestamp when there is one, else keep the stored value.
    SetOrKeep(Option<&'a str>),
}

struct ApplyStatusOptions<'a> {
    status: &'a str,
    source: TrackStatusSource,
    /// Explicit want-to-watch override (None = existing per-status default).
    want_to_watch: Option<bool>,
    /// `Some(override)` applies the status-menu priority rules (override when
    /// the title is planned, else clear); `None` leaves the priority untouched.
    planned_priority: Option<Option<&'a str>>,
    /// Optional tier to apply with `COALESCE` (entry sync).
    tier: Option<&'a str>,
    /// TMDB episodes used for a user-initiated Completed backfill on TV.
    episodes: &'a [EpisodeSeed],
    last_watched: LastWatchedRule<'a>,
}

/// Everything needed to undo one user-initiated Completed exactly: title
/// fields, per-file watched flags, bookmarks cleared by the backfill and the
/// episode rows that call inserted.
#[derive(Clone)]
struct ManualItemSnapshot {
    track_status: String,
    watch_status: String,
    want_to_watch: i64,
    planned_priority: Option<String>,
    tier: Option<String>,
    completed_at: Option<String>,
    last_watched_at: Option<String>,
    last_watched_season: Option<i32>,
    last_watched_episode: Option<i32>,
    updated_at: Option<String>,
}

#[derive(Clone)]
struct ManualFileSnapshot {
    id: i64,
    watched: i64,
    last_watched_at: Option<String>,
}

#[derive(Clone)]
struct ManualCompletionSnapshot {
    item: ManualItemSnapshot,
    files: Vec<ManualFileSnapshot>,
    deleted_bookmarks: Vec<PlaybackProgress>,
    added_episodes: Vec<AddedEpisode>,
}

/// What `undo_playback_completion` needs for the most recent newly-watched
/// completion of one playable.
enum PlaybackUndoRecord {
    /// A newly ticked TV episode: delete the tick, clear the file flag, recompute.
    Episode,
    /// A movie file that was not watched before: restore its watched state.
    File {
        file_id: i64,
        watched_before: i64,
        last_watched_before: Option<String>,
    },
    /// A movie without an indexed file whose title status was set to Completed.
    Title(Box<ManualCompletionSnapshot>),
}

#[derive(Debug, Clone)]
pub struct DirectDownloadRecord {
    pub hash: String,
    pub url: String,
    pub headers_json: String,
    pub title: String,
    pub year: Option<i32>,
    pub media_type: String,
    pub tmdb_id: Option<i64>,
    pub save_path: String,
    pub out_path: String,
    pub total_size: i64,
    pub downloaded: i64,
    pub state: String,
    pub chunk_size: i64,
    pub completed_json: String,
    pub etag: Option<String>,
    pub last_modified: Option<String>,
    pub added_on: i64,
    pub updated_at: i64,
}

pub struct Database {
    pub conn: Mutex<Connection>,
    pub shared_keys_path: Option<PathBuf>,
    manual_undo: Mutex<HashMap<i64, ManualCompletionSnapshot>>,
    playback_undo: Mutex<HashMap<(i64, i32, i32), PlaybackUndoRecord>>,
}

fn new_undo_maps() -> (
    Mutex<HashMap<i64, ManualCompletionSnapshot>>,
    Mutex<HashMap<(i64, i32, i32), PlaybackUndoRecord>>,
) {
    (Mutex::new(HashMap::new()), Mutex::new(HashMap::new()))
}

pub(crate) fn validate_track_status(status: &str) -> Result<(), String> {
    if matches!(
        status,
        "none" | "in_progress" | "planned" | "completed" | "on_hold" | "dropped"
    ) {
        Ok(())
    } else {
        Err(format!("Invalid track_status: {}", status))
    }
}

/// Validates and normalizes a tier: `None` / blank clears the tier, otherwise
/// it must be one of the five tiers.
fn normalize_tier(tier: Option<&str>) -> Result<Option<&str>, String> {
    let Some(raw) = tier.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    match raw {
        "favorite" | "loved" | "liked" | "mixed" | "disliked" => Ok(Some(raw)),
        _ => Err("Invalid tier".to_string()),
    }
}

pub(crate) fn validate_tier(tier: Option<&str>) -> Result<(), String> {
    normalize_tier(tier).map(|_| ())
}

fn capture_manual_snapshot(
    conn: &Connection,
    media_id: i64,
) -> Result<ManualCompletionSnapshot, String> {
    let item = conn
        .query_row(
            "SELECT track_status, watch_status, want_to_watch, planned_priority, tier,
                    completed_at, last_watched_at, last_watched_season, last_watched_episode,
                    updated_at
             FROM media_items WHERE id = ?1",
            params![media_id],
            |r| {
                Ok(ManualItemSnapshot {
                    track_status: r.get(0)?,
                    watch_status: r.get(1)?,
                    want_to_watch: r.get(2)?,
                    planned_priority: r.get(3)?,
                    tier: r.get(4)?,
                    completed_at: r.get(5)?,
                    last_watched_at: r.get(6)?,
                    last_watched_season: r.get(7)?,
                    last_watched_episode: r.get(8)?,
                    updated_at: r.get(9)?,
                })
            },
        )
        .map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare("SELECT id, watched, last_watched_at FROM media_files WHERE media_item_id = ?1 ORDER BY id")
        .map_err(|e| e.to_string())?;
    let files = stmt
        .query_map(params![media_id], |r| {
            Ok(ManualFileSnapshot {
                id: r.get(0)?,
                watched: r.get(1)?,
                last_watched_at: r.get(2)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(ManualCompletionSnapshot {
        item,
        files,
        deleted_bookmarks: Vec::new(),
        added_episodes: Vec::new(),
    })
}

fn restore_manual_snapshot(
    conn: &Connection,
    media_id: i64,
    snapshot: &ManualCompletionSnapshot,
) -> Result<(), String> {
    for ep in &snapshot.added_episodes {
        conn.execute(
            "DELETE FROM watched_episodes
             WHERE media_item_id = ?1 AND season_number = ?2 AND episode_number = ?3",
            params![media_id, ep.season_number, ep.episode_number],
        )
        .map_err(|e| e.to_string())?;
    }
    for file in &snapshot.files {
        conn.execute(
            "UPDATE media_files SET watched = ?1, last_watched_at = ?2
             WHERE id = ?3 AND media_item_id = ?4",
            params![file.watched, file.last_watched_at, file.id, media_id],
        )
        .map_err(|e| e.to_string())?;
    }
    let item = &snapshot.item;
    conn.execute(
        "UPDATE media_items
         SET track_status = ?1,
             watch_status = ?2,
             want_to_watch = ?3,
             planned_priority = ?4,
             tier = ?5,
             completed_at = ?6,
             last_watched_at = ?7,
             last_watched_season = ?8,
             last_watched_episode = ?9,
             updated_at = ?10,
             sync_dirty = 1
         WHERE id = ?11",
        params![
            item.track_status,
            item.watch_status,
            item.want_to_watch,
            item.planned_priority,
            item.tier,
            item.completed_at,
            item.last_watched_at,
            item.last_watched_season,
            item.last_watched_episode,
            item.updated_at,
            media_id
        ],
    )
    .map_err(|e| e.to_string())?;
    for bookmark in &snapshot.deleted_bookmarks {
        conn.execute(
            "INSERT OR REPLACE INTO playback_progress
                 (media_item_id, season_number, episode_number, position_ms, duration_ms,
                  watch_seconds, finished_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                bookmark.media_item_id,
                bookmark.season_number,
                bookmark.episode_number,
                bookmark.position_ms,
                bookmark.duration_ms,
                bookmark.watch_seconds,
                bookmark.finished_at,
                bookmark.updated_at
            ],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Stamps a playback_progress row as finished at position 0 (player
/// completion). Keeps accumulated watch time and the known duration.
fn mark_progress_finished(
    conn: &Connection,
    media_item_id: i64,
    season_number: i32,
    episode_number: i32,
    duration_ms: Option<i64>,
    now: &str,
) -> Result<(), String> {
    conn.execute(
        "INSERT INTO playback_progress
             (media_item_id, season_number, episode_number, position_ms, duration_ms,
              watch_seconds, finished_at, updated_at)
         VALUES (?1, ?2, ?3, 0, ?4, 0, ?5, ?5)
         ON CONFLICT(media_item_id, season_number, episode_number) DO UPDATE SET
             position_ms = 0,
             duration_ms = COALESCE(excluded.duration_ms, playback_progress.duration_ms),
             finished_at = excluded.finished_at,
             updated_at = excluded.updated_at",
        params![
            media_item_id,
            season_number,
            episode_number,
            duration_ms.filter(|d| *d > 0),
            now
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Turns a finished playback_progress row back into a paused bookmark when
/// Undo is pressed in the player. Creates the row if it was removed meanwhile.
fn restore_progress_unfinished(
    conn: &Connection,
    media_item_id: i64,
    season_number: i32,
    episode_number: i32,
    position_ms: i64,
    now: &str,
) -> Result<(), String> {
    let position = position_ms.max(0);
    let changed = conn
        .execute(
            "UPDATE playback_progress
             SET finished_at = NULL, position_ms = ?4, updated_at = ?5
             WHERE media_item_id = ?1 AND season_number = ?2 AND episode_number = ?3",
            params![
                media_item_id,
                season_number,
                episode_number,
                position,
                now
            ],
        )
        .map_err(|e| e.to_string())?;
    if changed == 0 {
        conn.execute(
            "INSERT INTO playback_progress
                 (media_item_id, season_number, episode_number, position_ms, duration_ms,
                  watch_seconds, finished_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, NULL, 0, NULL, ?5)",
            params![
                media_item_id,
                season_number,
                episode_number,
                position,
                now
            ],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// One status-transition helper (plan §1.2.1). Every change of
/// `track_status` — explicit status changes, entry sync, recompute and
/// playback completion — goes through here, so the fixed side effects live in
/// one place:
/// - Completed by the user: TV backfills every missing episode from `episodes`
///   (clearing only the bookmarks of the episodes just ticked); movie files
///   become watched. Recomputed Completed never changes ticks.
/// - Planned / Untracked: TV tick rows and `last_watched_season/episode` are
///   cleared and files become unwatched. Bookmarks stay.
/// - Active / On Hold / Dropped: ticks, files and bookmarks are unchanged.
///
/// Returns the outcome plus (for a user-initiated Completed) the snapshot
/// needed by the undo paths.
fn apply_track_status(
    conn: &Connection,
    media_id: i64,
    opts: &ApplyStatusOptions<'_>,
    now: &str,
) -> Result<(TrackStatusOutcome, Option<ManualCompletionSnapshot>), String> {
    validate_track_status(opts.status)?;
    let status = opts.status;
    let (
        media_type,
        prev_status,
        prev_want,
        prev_priority,
        prev_completed,
        prev_last_watched,
        prev_last_season,
        prev_last_episode,
    ): (
        String,
        String,
        i64,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<i32>,
        Option<i32>,
    ) = conn
        .query_row(
            "SELECT media_type, track_status, want_to_watch, planned_priority, completed_at,
                    last_watched_at, last_watched_season, last_watched_episode
             FROM media_items WHERE id = ?1",
            params![media_id],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                ))
            },
        )
        .map_err(|e| e.to_string())?;

    let mut snapshot = if opts.source == TrackStatusSource::User && status == "completed" {
        Some(capture_manual_snapshot(conn, media_id)?)
    } else {
        None
    };

    let prev_want_bool = prev_want != 0;
    let next_want = match opts.want_to_watch {
        Some(v) => v,
        None => {
            if status == "completed" {
                false
            } else if status == "planned" {
                true
            } else {
                prev_want_bool
            }
        }
    };
    let is_planned = status == "planned" || next_want;
    let next_priority: Option<String> = match opts.planned_priority {
        Some(override_priority) => {
            if is_planned {
                match override_priority {
                    Some(p @ ("up_next" | "high" | "normal")) => Some(p.to_string()),
                    _ => prev_priority.clone(),
                }
            } else {
                None
            }
        }
        None => prev_priority.clone(),
    };
    let next_completed = next_completed_at(&prev_status, status, prev_completed.as_deref(), now);
    let legacy_status = tracker_to_legacy_status(status, next_want);
    let next_last_watched: Option<String> = match opts.last_watched {
        LastWatchedRule::Set(ts) => Some(ts.to_string()),
        LastWatchedRule::Clear => None,
        LastWatchedRule::Keep => prev_last_watched.clone(),
        LastWatchedRule::SetOrKeep(ts) => {
            ts.map(|s| s.to_string()).or_else(|| prev_last_watched.clone())
        }
    };

    conn.execute(
        "UPDATE media_items
         SET track_status = ?1,
             want_to_watch = ?2,
             planned_priority = ?3,
             watch_status = ?4,
             completed_at = ?5,
             last_watched_at = ?6,
             last_watched_season = ?7,
             last_watched_episode = ?8,
             updated_at = ?9,
             sync_dirty = 1,
             tier = COALESCE(?10, tier)
         WHERE id = ?11",
        params![
            status,
            if next_want { 1 } else { 0 },
            next_priority,
            legacy_status,
            next_completed,
            next_last_watched,
            prev_last_season,
            prev_last_episode,
            now,
            opts.tier,
            media_id
        ],
    )
    .map_err(|e| e.to_string())?;

    let mut added_episodes: Vec<AddedEpisode> = Vec::new();
    if status == "completed" {
        if opts.source == TrackStatusSource::User {
            if media_type == "tv" && !opts.episodes.is_empty() {
                let mut last_added: Option<(i32, i32)> = None;
                let mut cleared_bookmarks: Vec<PlaybackProgress> = Vec::new();
                for ep in opts.episodes {
                    let exists: bool = conn
                        .query_row(
                            "SELECT EXISTS(SELECT 1 FROM watched_episodes
                             WHERE media_item_id = ?1 AND season_number = ?2 AND episode_number = ?3)",
                            params![media_id, ep.season_number, ep.episode_number],
                            |r| r.get(0),
                        )
                        .map_err(|e| e.to_string())?;
                    if exists {
                        continue;
                    }
                    let changed = conn
                        .execute(
                            "INSERT OR IGNORE INTO watched_episodes
                                (media_item_id, season_number, episode_number, episode_title, runtime, watched_at)
                             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                            params![
                                media_id,
                                ep.season_number,
                                ep.episode_number,
                                ep.episode_title,
                                ep.runtime,
                                now
                            ],
                        )
                        .map_err(|e| e.to_string())?;
                    if changed == 0 {
                        continue;
                    }
                    added_episodes.push(AddedEpisode {
                        season_number: ep.season_number,
                        episode_number: ep.episode_number,
                    });
                    let pair = (ep.season_number, ep.episode_number);
                    if last_added.map(|p| pair > p).unwrap_or(true) {
                        last_added = Some(pair);
                    }
                    // A playable that just got ticked loses its own bookmark;
                    // bookmarks on already-ticked episodes were never touched.
                    let bookmark: Option<PlaybackProgress> = conn
                        .query_row(
                            "SELECT media_item_id, season_number, episode_number, position_ms,
                                    duration_ms, watch_seconds, finished_at, updated_at
                             FROM playback_progress
                             WHERE media_item_id = ?1 AND season_number = ?2 AND episode_number = ?3",
                            params![media_id, ep.season_number, ep.episode_number],
                            |r| {
                                Ok(PlaybackProgress {
                                    media_item_id: r.get(0)?,
                                    season_number: r.get(1)?,
                                    episode_number: r.get(2)?,
                                    position_ms: r.get(3)?,
                                    duration_ms: r.get(4)?,
                                    watch_seconds: r.get(5)?,
                                    finished_at: r.get(6)?,
                                    updated_at: r.get(7)?,
                                })
                            },
                        )
                        .optional()
                        .map_err(|e| e.to_string())?;
                    if let Some(row) = bookmark {
                        cleared_bookmarks.push(row);
                        conn.execute(
                            "DELETE FROM playback_progress
                             WHERE media_item_id = ?1 AND season_number = ?2 AND episode_number = ?3",
                            params![media_id, ep.season_number, ep.episode_number],
                        )
                        .map_err(|e| e.to_string())?;
                    }
                }
                if let Some((season_number, episode_number)) = last_added {
                    conn.execute(
                        "UPDATE media_items SET last_watched_season = ?1, last_watched_episode = ?2 WHERE id = ?3",
                        params![season_number, episode_number, media_id],
                    )
                    .map_err(|e| e.to_string())?;
                }
                if let Some(snap) = snapshot.as_mut() {
                    snap.deleted_bookmarks = cleared_bookmarks;
                }
            }
            // Existing rule: marking Completed marks the title's files watched.
            conn.execute(
                "UPDATE media_files SET watched = 1 WHERE media_item_id = ?1",
                params![media_id],
            )
            .map_err(|e| e.to_string())?;
        }
    } else if status == "none" || status == "planned" {
        if media_type == "tv" {
            conn.execute(
                "DELETE FROM watched_episodes WHERE media_item_id = ?1",
                params![media_id],
            )
            .map_err(|e| e.to_string())?;
            conn.execute(
                "UPDATE media_items SET last_watched_season = NULL, last_watched_episode = NULL WHERE id = ?1",
                params![media_id],
            )
            .map_err(|e| e.to_string())?;
        }
        conn.execute(
            "UPDATE media_files SET watched = 0, last_watched_at = NULL WHERE media_item_id = ?1",
            params![media_id],
        )
        .map_err(|e| e.to_string())?;
    }

    if let Some(snap) = snapshot.as_mut() {
        snap.added_episodes = added_episodes.clone();
    }
    let outcome = TrackStatusOutcome {
        previous_status: prev_status,
        status: status.to_string(),
        can_undo: !added_episodes.is_empty(),
        added_episodes,
    };
    Ok((outcome, snapshot))
}

impl Database {
    pub fn init(db_path: PathBuf) -> Result<Self, String> {
        Self::init_with_shared_keys(db_path, None)
    }

    pub fn init_with_shared_keys(
        db_path: PathBuf,
        shared_keys_path: Option<PathBuf>,
    ) -> Result<Self, String> {
        let conn = Self::open_and_migrate(db_path)?;
        let (manual_undo, playback_undo) = new_undo_maps();
        Ok(Self {
            conn: Mutex::new(conn),
            shared_keys_path,
            manual_undo,
            playback_undo,
        })
    }

    pub fn swap_db(&self, db_path: PathBuf) -> Result<(), String> {
        let new_conn = Self::open_and_migrate(db_path)?;
        let mut guard = self.conn.lock().map_err(|e| e.to_string())?;
        *guard = new_conn;
        Ok(())
    }

    pub fn conn_lock(&self) -> Result<std::sync::MutexGuard<'_, Connection>, String> {
        self.conn.lock().map_err(|e| e.to_string())
    }

    pub fn checkpoint(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        Ok(())
    }

    fn open_and_migrate(db_path: PathBuf) -> Result<Connection, String> {
        if let Some(parent) = db_path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        // Write a one-time safety backup before running schema v2 migration on an existing DB
        let backup_path = db_path.with_file_name("watchflow.db.bak");
        let db_existed = db_path.exists();
        let conn = Connection::open(&db_path).map_err(|e| e.to_string())?;
        if db_existed && !backup_path.exists() {
            let already_migrated: bool = conn
                .query_row(
                    "SELECT value FROM settings WHERE key = 'schema_v2_tracker_migrated'",
                    [],
                    |r| r.get::<_, String>(0),
                )
                .optional()
                .ok()
                .flatten()
                .map(|v| v == "true")
                .unwrap_or(false);
            if !already_migrated {
                let _ = std::fs::copy(&db_path, &backup_path);
            }
        }
        // Write a one-time safety backup before running schema v3 migration on an existing DB
        if db_existed {
            let v3_migrated: bool = conn
                .query_row(
                    "SELECT value FROM settings WHERE key = 'schema_v3_provider_agnostic_migrated'",
                    [],
                    |r| r.get::<_, String>(0),
                )
                .optional()
                .ok()
                .flatten()
                .map(|v| v == "true")
                .unwrap_or(false);
            if !v3_migrated {
                let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
                let backup_v3 = db_path.with_file_name("watchflow.db.bak-pre-v3");
                if !backup_v3.exists() {
                    let _ = std::fs::copy(&db_path, &backup_v3);
                }
            }
        }
        conn.execute_batch(
            "
            PRAGMA foreign_keys = ON;
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA temp_store = MEMORY;
            PRAGMA cache_size = -16000;
            PRAGMA busy_timeout = 5000;

            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS watched_folders (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                path TEXT NOT NULL UNIQUE,
                media_hint TEXT NOT NULL DEFAULT 'auto',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS media_items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                tmdb_id INTEGER,
                media_type TEXT NOT NULL,
                title TEXT NOT NULL,
                original_title TEXT,
                year INTEGER,
                overview TEXT,
                director TEXT,
                genres_json TEXT NOT NULL DEFAULT '[]',
                keywords_json TEXT NOT NULL DEFAULT '[]',
                cast_json TEXT NOT NULL DEFAULT '[]',
                rating REAL,
                runtime INTEGER,
                poster_local_path TEXT,
                backdrop_local_path TEXT,
                watch_status TEXT NOT NULL DEFAULT 'untracked',
                mood TEXT NOT NULL DEFAULT 'uncategorized',
                mood_locked INTEGER NOT NULL DEFAULT 0,
                last_watched_at TEXT,
                added_at TEXT NOT NULL
            );

            CREATE UNIQUE INDEX IF NOT EXISTS idx_media_tmdb_type
                ON media_items(tmdb_id, media_type)
                WHERE tmdb_id IS NOT NULL;

            CREATE TABLE IF NOT EXISTS media_files (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                media_item_id INTEGER NOT NULL,
                folder_id INTEGER,
                file_path TEXT NOT NULL UNIQUE,
                file_name TEXT NOT NULL,
                file_size INTEGER NOT NULL DEFAULT 0,
                season INTEGER,
                episode INTEGER,
                episode_title TEXT,
                resolution TEXT,
                has_subtitles INTEGER NOT NULL DEFAULT 0,
                watched INTEGER NOT NULL DEFAULT 0,
                last_watched_at TEXT,
                added_at TEXT NOT NULL,
                FOREIGN KEY (media_item_id) REFERENCES media_items(id) ON DELETE CASCADE,
                FOREIGN KEY (folder_id) REFERENCES watched_folders(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS ignored_paths (
                file_path TEXT PRIMARY KEY,
                created_at TEXT NOT NULL,
                title TEXT
            );

            CREATE TABLE IF NOT EXISTS torrent_matches (
                hash TEXT PRIMARY KEY,
                tmdb_id INTEGER,
                media_type TEXT NOT NULL,
                title TEXT NOT NULL,
                year INTEGER,
                director TEXT,
                genres_json TEXT NOT NULL DEFAULT '[]',
                poster_local_path TEXT,
                rating REAL,
                runtime INTEGER,
                resolution TEXT,
                is_media INTEGER NOT NULL DEFAULT 1,
                media_item_id INTEGER,
                files_checked INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS watched_episodes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                media_item_id INTEGER NOT NULL,
                season_number INTEGER NOT NULL,
                episode_number INTEGER NOT NULL,
                episode_title TEXT,
                runtime INTEGER,
                watched_at TEXT NOT NULL,
                FOREIGN KEY (media_item_id) REFERENCES media_items(id) ON DELETE CASCADE,
                UNIQUE(media_item_id, season_number, episode_number)
            );

            CREATE TABLE IF NOT EXISTS custom_lists (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                slug TEXT NOT NULL UNIQUE,
                description TEXT,
                list_mode TEXT NOT NULL DEFAULT 'standard',
                default_view_mode TEXT NOT NULL DEFAULT 'minimal',
                default_group_by TEXT NOT NULL DEFAULT 'none',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS custom_list_items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                list_id INTEGER NOT NULL,
                media_item_id INTEGER NOT NULL,
                notes TEXT,
                tier TEXT,
                sort_order INTEGER NOT NULL DEFAULT 0,
                added_at TEXT NOT NULL,
                FOREIGN KEY (list_id) REFERENCES custom_lists(id) ON DELETE CASCADE,
                FOREIGN KEY (media_item_id) REFERENCES media_items(id) ON DELETE CASCADE,
                UNIQUE(list_id, media_item_id)
            );

            CREATE TABLE IF NOT EXISTS custom_list_people (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                list_id INTEGER NOT NULL,
                tmdb_person_id INTEGER,
                name TEXT NOT NULL,
                department TEXT,
                known_for TEXT,
                profile_url TEXT,
                notes TEXT,
                tier TEXT,
                sort_order INTEGER NOT NULL DEFAULT 0,
                added_at TEXT NOT NULL,
                FOREIGN KEY (list_id) REFERENCES custom_lists(id) ON DELETE CASCADE,
                UNIQUE(list_id, name)
            );

            CREATE TABLE IF NOT EXISTS entries (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                media_item_id INTEGER NOT NULL,
                status TEXT,
                logged_date TEXT,
                date_precision TEXT,
                is_rewatch INTEGER NOT NULL DEFAULT 0,
                tier TEXT,
                body TEXT,
                is_review INTEGER NOT NULL DEFAULT 0,
                has_spoilers INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                sync_dirty INTEGER NOT NULL DEFAULT 0,
                snapshot_title TEXT,
                snapshot_media_type TEXT,
                snapshot_year INTEGER,
                snapshot_poster_local_path TEXT,
                snapshot_runtime INTEGER
            );

            CREATE INDEX IF NOT EXISTS idx_entries_media
                ON entries(media_item_id, logged_date DESC);

            CREATE INDEX IF NOT EXISTS idx_entries_date
                ON entries(logged_date DESC, created_at DESC);

            CREATE INDEX IF NOT EXISTS idx_media_files_item
                ON media_files(media_item_id);

            CREATE INDEX IF NOT EXISTS idx_watched_episodes_item
                ON watched_episodes(media_item_id);

            CREATE INDEX IF NOT EXISTS idx_media_items_tmdb
                ON media_items(tmdb_id, media_type);

            CREATE TABLE IF NOT EXISTS response_cache (
                cache_key TEXT PRIMARY KEY,
                payload TEXT NOT NULL,
                expires_at INTEGER NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_response_cache_expires
                ON response_cache(expires_at);

            CREATE TABLE IF NOT EXISTS want_to_download (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                tmdb_id INTEGER NOT NULL,
                media_type TEXT NOT NULL,
                title TEXT NOT NULL,
                year INTEGER,
                director TEXT,
                genres_json TEXT NOT NULL DEFAULT '[]',
                runtime INTEGER,
                poster_local_path TEXT,
                overview TEXT,
                preferred_quality TEXT,
                added_at TEXT NOT NULL,
                is_available INTEGER NOT NULL DEFAULT 0,
                available_at TEXT,
                notified_read INTEGER NOT NULL DEFAULT 0,
                notified_cleared INTEGER NOT NULL DEFAULT 0,
                UNIQUE(tmdb_id, media_type)
            );

            CREATE TABLE IF NOT EXISTS direct_downloads (
                hash TEXT PRIMARY KEY,
                url TEXT NOT NULL,
                headers_json TEXT NOT NULL DEFAULT '{}',
                title TEXT NOT NULL,
                year INTEGER,
                media_type TEXT NOT NULL DEFAULT 'movie',
                tmdb_id INTEGER,
                save_path TEXT NOT NULL,
                out_path TEXT NOT NULL,
                total_size INTEGER NOT NULL DEFAULT 0,
                downloaded INTEGER NOT NULL DEFAULT 0,
                state TEXT NOT NULL DEFAULT 'pausedDL',
                chunk_size INTEGER NOT NULL DEFAULT 0,
                completed_json TEXT NOT NULL DEFAULT '[]',
                etag TEXT,
                last_modified TEXT,
                added_on INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            ",
        )
        .map_err(|e| e.to_string())?;

        conn.execute_batch(PLAYBACK_PROGRESS_SQL)
            .map_err(|e| e.to_string())?;
        conn.execute_batch(SUBTITLE_PREFS_SQL)
            .map_err(|e| e.to_string())?;
        conn.execute_batch(SCREENSHOTS_SQL)
            .map_err(|e| e.to_string())?;

        // D8: screenshots remember where they were taken from so the title
        // page can reopen that video at the capture time. Existing databases
        // get the new nullable columns added in place.
        let shot_cols: Vec<String> = conn
            .prepare("PRAGMA table_info(screenshots)")
            .and_then(|mut s| {
                let rows = s.query_map([], |r| r.get::<_, String>(1))?;
                Ok(rows.flatten().collect())
            })
            .unwrap_or_default();
        for (col, def) in [
            ("source_path", "TEXT"),
            ("season", "INTEGER"),
            ("episode", "INTEGER"),
            ("file_id", "INTEGER"),
            ("episode_title", "TEXT"),
            ("runtime", "INTEGER"),
        ] {
            if !shot_cols.iter().any(|c| c == col) {
                let _ = conn.execute(
                    &format!("ALTER TABLE screenshots ADD COLUMN {} {}", col, def),
                    [],
                );
            }
        }

        let wtd_cols: Vec<String> = conn
            .prepare("PRAGMA table_info(want_to_download)")
            .and_then(|mut s| {
                let rows = s.query_map([], |r| r.get::<_, String>(1))?;
                Ok(rows.flatten().collect())
            })
            .unwrap_or_default();
        let cl_cols: Vec<String> = conn
            .prepare("PRAGMA table_info(custom_lists)")
            .and_then(|mut s| {
                let rows = s.query_map([], |r| r.get::<_, String>(1))?;
                Ok(rows.flatten().collect())
            })
            .unwrap_or_default();
        if !cl_cols.iter().any(|c| c == "list_type") {
            let _ = conn.execute(
                "ALTER TABLE custom_lists ADD COLUMN list_type TEXT NOT NULL DEFAULT 'media'",
                [],
            );
        }

        if !wtd_cols.iter().any(|c| c == "is_available") {
            let _ = conn.execute(
                "ALTER TABLE want_to_download ADD COLUMN is_available INTEGER NOT NULL DEFAULT 0",
                [],
            );
            let _ = conn.execute("ALTER TABLE want_to_download ADD COLUMN available_at TEXT", []);
            let _ = conn.execute(
                "ALTER TABLE want_to_download ADD COLUMN notified_read INTEGER NOT NULL DEFAULT 0",
                [],
            );
        }
        if !wtd_cols.iter().any(|c| c == "last_seen_season") {
            let _ = conn.execute(
                "ALTER TABLE want_to_download ADD COLUMN last_seen_season INTEGER",
                [],
            );
            let _ = conn.execute(
                "ALTER TABLE want_to_download ADD COLUMN last_seen_episode INTEGER",
                [],
            );
            let _ = conn.execute(
                "ALTER TABLE want_to_download ADD COLUMN latest_release_label TEXT",
                [],
            );
        }
        if !wtd_cols.iter().any(|c| c == "notified_cleared") {
            let _ = conn.execute(
                "ALTER TABLE want_to_download ADD COLUMN notified_cleared INTEGER NOT NULL DEFAULT 0",
                [],
            );
        }
        if !wtd_cols.iter().any(|c| c == "original_language") {
            let _ = conn.execute(
                "ALTER TABLE want_to_download ADD COLUMN original_language TEXT",
                [],
            );
        }
        if !wtd_cols.iter().any(|c| c == "origin_country_json") {
            let _ = conn.execute(
                "ALTER TABLE want_to_download ADD COLUMN origin_country_json TEXT",
                [],
            );
        }

        // Migrate torrent_matches columns safely without wiping existing Fix Match rows
        let tm_cols: Vec<String> = conn
            .prepare("PRAGMA table_info(torrent_matches)")
            .and_then(|mut s| {
                let rows = s.query_map([], |r| r.get::<_, String>(1))?;
                Ok(rows.flatten().collect())
            })
            .unwrap_or_default();
        if !tm_cols.iter().any(|c| c == "director") {
            let _ = conn.execute("ALTER TABLE torrent_matches ADD COLUMN director TEXT", []);
            let _ = conn.execute(
                "ALTER TABLE torrent_matches ADD COLUMN genres_json TEXT NOT NULL DEFAULT '[]'",
                [],
            );
        }
        if !tm_cols.iter().any(|c| c == "is_media") {
            let _ = conn.execute(
                "ALTER TABLE torrent_matches ADD COLUMN is_media INTEGER NOT NULL DEFAULT 1",
                [],
            );
            let _ = conn.execute("ALTER TABLE torrent_matches ADD COLUMN media_item_id INTEGER", []);
        }
        if !tm_cols.iter().any(|c| c == "files_checked") {
            let _ = conn.execute(
                "ALTER TABLE torrent_matches ADD COLUMN files_checked INTEGER NOT NULL DEFAULT 0",
                [],
            );
        }
        if !tm_cols.iter().any(|c| c == "runtime") {
            let _ = conn.execute("ALTER TABLE torrent_matches ADD COLUMN runtime INTEGER", []);
        }

        // Migrate legacy media_files where folder_id had NOT NULL constraint
        let needs_nullable_folder: bool = conn
            .prepare("PRAGMA table_info(media_files)")
            .and_then(|mut s| {
                let rows = s.query_map([], |r| {
                    Ok((r.get::<_, String>(1)?, r.get::<_, i64>(3)?))
                })?;
                let mut flag = false;
                for r in rows.flatten() {
                    if r.0 == "folder_id" && r.1 == 1 {
                        flag = true;
                    }
                }
                Ok(flag)
            })
            .unwrap_or(false);

        if needs_nullable_folder {
            conn.execute_batch(
                "
                PRAGMA foreign_keys = OFF;
                CREATE TABLE media_files_new (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    media_item_id INTEGER NOT NULL,
                    folder_id INTEGER,
                    file_path TEXT NOT NULL UNIQUE,
                    file_name TEXT NOT NULL,
                    file_size INTEGER NOT NULL DEFAULT 0,
                    season INTEGER,
                    episode INTEGER,
                    episode_title TEXT,
                    resolution TEXT,
                    has_subtitles INTEGER NOT NULL DEFAULT 0,
                    watched INTEGER NOT NULL DEFAULT 0,
                    last_watched_at TEXT,
                    added_at TEXT NOT NULL,
                    FOREIGN KEY (media_item_id) REFERENCES media_items(id) ON DELETE CASCADE,
                    FOREIGN KEY (folder_id) REFERENCES watched_folders(id) ON DELETE CASCADE
                );
                INSERT INTO media_files_new SELECT * FROM media_files;
                DROP TABLE media_files;
                ALTER TABLE media_files_new RENAME TO media_files;
                PRAGMA foreign_keys = ON;
                ",
            )
            .map_err(|e| e.to_string())?;
        }

        // Ensure duration_secs column exists on media_files
        let has_duration_col: bool = {
            let mut stmt = conn
                .prepare("PRAGMA table_info(media_files)")
                .map_err(|e| e.to_string())?;
            let names: Vec<String> = stmt
                .query_map([], |r| r.get::<_, String>(1))
                .map_err(|e| e.to_string())?
                .filter_map(|r| r.ok())
                .collect();
            names.iter().any(|n| n == "duration_secs")
        };
        if !has_duration_col {
            conn.execute("ALTER TABLE media_files ADD COLUMN duration_secs INTEGER", [])
                .map_err(|e| e.to_string())?;
        }

        // Ensure keywords_json, mood, mood_locked columns exist on media_items
        let media_cols: Vec<String> = {
            let mut stmt = conn
                .prepare("PRAGMA table_info(media_items)")
                .map_err(|e| e.to_string())?;
            let names: Vec<String> = stmt
                .query_map([], |r| r.get::<_, String>(1))
                .map_err(|e| e.to_string())?
                .filter_map(|r| r.ok())
                .collect();
            names
        };
        if !media_cols.iter().any(|n| n == "keywords_json") {
            conn.execute(
                "ALTER TABLE media_items ADD COLUMN keywords_json TEXT NOT NULL DEFAULT '[]'",
                [],
            )
            .map_err(|e| e.to_string())?;
        }
        if !media_cols.iter().any(|n| n == "mood") {
            conn.execute(
                "ALTER TABLE media_items ADD COLUMN mood TEXT NOT NULL DEFAULT 'uncategorized'",
                [],
            )
            .map_err(|e| e.to_string())?;
        }
        if !media_cols.iter().any(|n| n == "mood_locked") {
            conn.execute(
                "ALTER TABLE media_items ADD COLUMN mood_locked INTEGER NOT NULL DEFAULT 0",
                [],
            )
            .map_err(|e| e.to_string())?;
        }

        // Schema v2 tracker columns (Musubi-aligned, non-destructive)
        for (col_name, col_def) in [
            ("imdb_id", "TEXT"),
            ("external_id", "TEXT"),
            ("track_status", "TEXT NOT NULL DEFAULT 'none'"),
            ("want_to_watch", "INTEGER NOT NULL DEFAULT 0"),
            ("planned_priority", "TEXT"),
            ("is_favorite", "INTEGER NOT NULL DEFAULT 0"),
            ("tier", "TEXT"),
            ("total_seasons", "INTEGER"),
            ("total_episodes", "INTEGER"),
            ("last_watched_season", "INTEGER"),
            ("last_watched_episode", "INTEGER"),
            ("completed_at", "TEXT"),
            ("updated_at", "TEXT"),
            ("sync_dirty", "INTEGER NOT NULL DEFAULT 0"),
            ("synced_at", "TEXT"),
            ("auto_match_disabled", "INTEGER NOT NULL DEFAULT 0"),
            ("original_language", "TEXT"),
            ("origin_country_json", "TEXT"),
        ] {
            if !media_cols.iter().any(|n| n == col_name) {
                let sql = format!("ALTER TABLE media_items ADD COLUMN {} {}", col_name, col_def);
                conn.execute(&sql, []).map_err(|e| e.to_string())?;
            }
        }

        conn.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_media_external_type
             ON media_items(external_id, media_type)
             WHERE external_id IS NOT NULL",
            [],
        )
        .map_err(|e| e.to_string())?;

        conn.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_media_imdb_type
             ON media_items(imdb_id, media_type)
             WHERE imdb_id IS NOT NULL",
            [],
        )
        .map_err(|e| e.to_string())?;

        // Migrate legacy watch_status values to updated terminology
        conn.execute_batch(
            "
            UPDATE media_items SET watch_status = 'to_watch' WHERE watch_status IN ('plan_to_watch', 'unwatched', 'up_next');
            ",
        )
        .map_err(|e| e.to_string())?;

        // One-time v2 tracker data backfill (guarded so future runs never overwrite user changes)
        let v2_migrated: bool = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'schema_v2_tracker_migrated'",
                [],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .map(|v| v == "true")
            .unwrap_or(false);

        if !v2_migrated {
            conn.execute_batch(
                "
                UPDATE media_items
                SET external_id = CAST(tmdb_id AS TEXT)
                WHERE tmdb_id IS NOT NULL AND external_id IS NULL;

                UPDATE media_items
                SET updated_at = COALESCE(last_watched_at, added_at)
                WHERE updated_at IS NULL;

                UPDATE media_items
                SET track_status = 'none', want_to_watch = 0
                WHERE watch_status = 'untracked';

                UPDATE media_items
                SET track_status = 'planned', want_to_watch = 1
                WHERE watch_status = 'to_watch';

                UPDATE media_items
                SET track_status = 'in_progress', want_to_watch = 0
                WHERE watch_status = 'watching';

                UPDATE media_items
                SET track_status = 'completed',
                    want_to_watch = 0,
                    completed_at = COALESCE(completed_at, last_watched_at, added_at)
                WHERE watch_status = 'watched';

                UPDATE media_items
                SET track_status = 'completed',
                    want_to_watch = 1,
                    completed_at = COALESCE(completed_at, last_watched_at, added_at)
                WHERE watch_status = 'rewatch';

                INSERT OR IGNORE INTO watched_episodes
                    (media_item_id, season_number, episode_number, episode_title, runtime, watched_at)
                SELECT
                    mf.media_item_id,
                    mf.season,
                    mf.episode,
                    mf.episode_title,
                    CASE WHEN mf.duration_secs IS NOT NULL AND mf.duration_secs > 0
                         THEN CAST(ROUND(mf.duration_secs / 60.0) AS INTEGER)
                         ELSE NULL END,
                    COALESCE(mf.last_watched_at, mi.last_watched_at, mf.added_at)
                FROM media_files mf
                JOIN media_items mi ON mi.id = mf.media_item_id
                WHERE mi.media_type = 'tv'
                  AND mf.watched = 1
                  AND mf.season IS NOT NULL
                  AND mf.episode IS NOT NULL;

                INSERT INTO settings (key, value)
                VALUES ('schema_v2_tracker_migrated', 'true')
                ON CONFLICT(key) DO UPDATE SET value = 'true';
                ",
            )
            .map_err(|e| e.to_string())?;
        }

        // Idempotent v3 provider-agnostic columns on torrent_matches & direct_downloads
        for table in ["torrent_matches", "direct_downloads"] {
            let pragma_sql = format!("PRAGMA table_info({})", table);
            let mut cols_stmt = conn.prepare(&pragma_sql).map_err(|e| e.to_string())?;
            let cols: Vec<String> = cols_stmt
                .query_map([], |r| r.get(1))
                .map_err(|e| e.to_string())?
                .filter_map(|r| r.ok())
                .collect();
            for (col_name, col_def) in [("imdb_id", "TEXT"), ("external_key", "TEXT")] {
                if !cols.iter().any(|c| c == col_name) {
                    let sql = format!("ALTER TABLE {} ADD COLUMN {} {}", table, col_name, col_def);
                    conn.execute(&sql, []).map_err(|e| e.to_string())?;
                }
            }
        }

        // One-time atomic v3 migration: make want_to_download provider-agnostic (nullable tmdb_id + imdb_id + external_key)
        let v3_migrated: bool = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'schema_v3_provider_agnostic_migrated'",
                [],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .map(|v| v == "true")
            .unwrap_or(false);

        if !v3_migrated {
            let wtd_cols: Vec<String> = conn
                .prepare("PRAGMA table_info(want_to_download)")
                .map_err(|e| e.to_string())?
                .query_map([], |r| r.get(1))
                .map_err(|e| e.to_string())?
                .filter_map(|r| r.ok())
                .collect();

            if !wtd_cols.iter().any(|c| c == "external_key") {
                conn.execute_batch(
                    "
                    BEGIN IMMEDIATE;

                    CREATE TABLE want_to_download_new (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        tmdb_id INTEGER,
                        imdb_id TEXT,
                        external_key TEXT NOT NULL,
                        media_type TEXT NOT NULL,
                        title TEXT NOT NULL,
                        year INTEGER,
                        director TEXT,
                        genres_json TEXT NOT NULL DEFAULT '[]',
                        runtime INTEGER,
                        poster_local_path TEXT,
                        overview TEXT,
                        preferred_quality TEXT,
                        added_at TEXT NOT NULL,
                        is_available INTEGER NOT NULL DEFAULT 0,
                        available_at TEXT,
                        notified_read INTEGER NOT NULL DEFAULT 0,
                        notified_cleared INTEGER NOT NULL DEFAULT 0,
                        last_seen_season INTEGER,
                        last_seen_episode INTEGER,
                        latest_release_label TEXT,
                        original_language TEXT,
                        origin_country_json TEXT,
                        UNIQUE(external_key, media_type)
                    );

                    INSERT INTO want_to_download_new (
                        id, tmdb_id, imdb_id, external_key, media_type, title, year, director,
                        genres_json, runtime, poster_local_path, overview, preferred_quality,
                        added_at, is_available, available_at, notified_read, notified_cleared,
                        last_seen_season, last_seen_episode, latest_release_label,
                        original_language, origin_country_json
                    )
                    SELECT
                        id,
                        tmdb_id,
                        NULL,
                        'tmdb:' || CAST(tmdb_id AS TEXT),
                        media_type,
                        title,
                        year,
                        director,
                        genres_json,
                        runtime,
                        poster_local_path,
                        overview,
                        preferred_quality,
                        added_at,
                        is_available,
                        available_at,
                        notified_read,
                        notified_cleared,
                        last_seen_season,
                        last_seen_episode,
                        latest_release_label,
                        original_language,
                        origin_country_json
                    FROM want_to_download;

                    DROP TABLE want_to_download;
                    ALTER TABLE want_to_download_new RENAME TO want_to_download;

                    INSERT INTO settings (key, value)
                    VALUES ('schema_v3_provider_agnostic_migrated', 'true')
                    ON CONFLICT(key) DO UPDATE SET value = 'true';

                    COMMIT;
                    ",
                )
                .map_err(|e| e.to_string())?;
            } else {
                conn.execute(
                    "INSERT INTO settings (key, value)
                     VALUES ('schema_v3_provider_agnostic_migrated', 'true')
                     ON CONFLICT(key) DO UPDATE SET value = 'true'",
                    [],
                )
                .map_err(|e| e.to_string())?;
            }
        }

        // Standardize combined TMDB TV genres and simplify "Science Fiction" -> "Sci-Fi"
        {
            let mut stmt = conn
                .prepare("SELECT id, genres_json FROM media_items WHERE genres_json LIKE '%&%' OR genres_json LIKE '%Science Fiction%'")
                .map_err(|e| e.to_string())?;
            let rows: Vec<(i64, String)> = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                .map_err(|e| e.to_string())?
                .filter_map(|r| r.ok())
                .collect();

            for (id, raw_json) in rows {
                if let Ok(parsed) = serde_json::from_str::<Vec<String>>(&raw_json) {
                    let normalized = normalize_genres(parsed);
                    if let Ok(next_json) = serde_json::to_string(&normalized) {
                        if next_json != raw_json {
                            let _ = conn.execute(
                                "UPDATE media_items SET genres_json = ?1 WHERE id = ?2",
                                params![next_json, id],
                            );
                        }
                    }
                }
            }
        }

        // Migrate entries into detached snapshots: diary entries must survive
        // when a title is removed from the library, so the FK cascade to
        // media_items is dropped and snapshot fields hold the title metadata.
        let entry_cols: Vec<String> = conn
            .prepare("PRAGMA table_info(entries)")
            .and_then(|mut s| {
                let rows = s.query_map([], |r| r.get::<_, String>(1))?;
                Ok(rows.flatten().collect())
            })
            .unwrap_or_default();
        if !entry_cols.iter().any(|c| c == "snapshot_title") {
            conn.execute_batch(
                "
                BEGIN;
                CREATE TABLE entries_snapshot (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    media_item_id INTEGER NOT NULL,
                    status TEXT,
                    logged_date TEXT,
                    date_precision TEXT,
                    is_rewatch INTEGER NOT NULL DEFAULT 0,
                    tier TEXT,
                    body TEXT,
                    is_review INTEGER NOT NULL DEFAULT 0,
                    has_spoilers INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    sync_dirty INTEGER NOT NULL DEFAULT 0,
                    snapshot_title TEXT,
                    snapshot_media_type TEXT,
                    snapshot_year INTEGER,
                    snapshot_poster_local_path TEXT,
                    snapshot_runtime INTEGER
                );
                INSERT INTO entries_snapshot
                    (id, media_item_id, status, logged_date, date_precision, is_rewatch, tier,
                     body, is_review, has_spoilers, created_at, updated_at, sync_dirty,
                     snapshot_title, snapshot_media_type, snapshot_year,
                     snapshot_poster_local_path, snapshot_runtime)
                SELECT e.id, e.media_item_id, e.status, e.logged_date, e.date_precision,
                       e.is_rewatch, e.tier, e.body, e.is_review, e.has_spoilers,
                       e.created_at, e.updated_at, e.sync_dirty,
                       mi.title, mi.media_type, mi.year, mi.poster_local_path, mi.runtime
                FROM entries e
                LEFT JOIN media_items mi ON mi.id = e.media_item_id;
                DROP TABLE entries;
                ALTER TABLE entries_snapshot RENAME TO entries;
                CREATE INDEX IF NOT EXISTS idx_entries_media
                    ON entries(media_item_id, logged_date DESC);
                CREATE INDEX IF NOT EXISTS idx_entries_date
                    ON entries(logged_date DESC, created_at DESC);
                COMMIT;
                ",
            )
            .map_err(|e| e.to_string())?;
        }

        let ignored_cols: Vec<String> = conn
            .prepare("PRAGMA table_info(ignored_paths)")
            .and_then(|mut s| {
                let rows = s.query_map([], |r| r.get::<_, String>(1))?;
                Ok(rows.flatten().collect())
            })
            .unwrap_or_default();
        if !ignored_cols.iter().any(|c| c == "title") {
            let _ = conn.execute("ALTER TABLE ignored_paths ADD COLUMN title TEXT", []);
        }

        Ok(conn)
    }

    pub fn migrate_cache_prefix(&self, old_prefix: &str, new_prefix: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let pattern = format!("{old_prefix}%");
        conn.execute(
            "UPDATE media_items SET poster_local_path = REPLACE(poster_local_path, ?1, ?2) WHERE poster_local_path LIKE ?3",
            params![old_prefix, new_prefix, pattern],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE media_items SET backdrop_local_path = REPLACE(backdrop_local_path, ?1, ?2) WHERE backdrop_local_path LIKE ?3",
            params![old_prefix, new_prefix, pattern],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_settings(&self) -> Result<AppSettings, String> {
        let shared_keys = self
            .shared_keys_path
            .as_ref()
            .and_then(|p| crate::profiles::read_shared_keys(p));

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut tmdb_api_key = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'tmdb_api_key'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or_default();

        if let Some(ref shared) = shared_keys {
            if !shared.tmdb_api_key.trim().is_empty() {
                tmdb_api_key = shared.tmdb_api_key.clone();
            }
        }

        let use_custom_tmdb_key = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'use_custom_tmdb_key'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .map(|v| v == "true")
            .or_else(|| shared_keys.as_ref().and_then(|s| s.use_custom_tmdb_key))
            .unwrap_or_else(|| !tmdb_api_key.trim().is_empty());

        let player_path = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'player_path'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or_default();

        let player_mode = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'player_mode'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .filter(|mode| mode == "builtin" || mode == "external")
            .unwrap_or_else(|| "external".to_string());

        let auto_apply_folder_posters = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'auto_apply_folder_posters'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .map(|v| v == "true")
            .unwrap_or(false);

        let mut gemini_api_key = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'gemini_api_key'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or_default();

        let raw_gemini_model = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'gemini_model'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or_else(|| "gemini-3.5-flash-lite".to_string());

        let gemini_model = match raw_gemini_model.as_str() {
            "" | "gemini-2.0-flash" | "gemini-2.5-flash" | "gemini-2.5-pro" | "gemini-3.1-flash-lite" | "gemini-3.1-flash-lite-preview" => {
                "gemini-3.5-flash-lite".to_string()
            }
            _ => raw_gemini_model,
        };

        let qbt_url_row = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'qbt_url'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .filter(|s| !s.trim().is_empty());

        let has_saved_qbt_url = qbt_url_row.is_some();
        let qbt_url = qbt_url_row.unwrap_or_else(|| "http://127.0.0.1:8080".to_string());

        let qbt_username = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'qbt_username'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or_default();

        let qbt_password = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'qbt_password'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or_default();

        let torrent_engine = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'torrent_engine'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .filter(|s| s == "builtin" || s == "qbittorrent")
            .unwrap_or_else(|| {
                if !qbt_username.trim().is_empty()
                    || !qbt_password.is_empty()
                    || (has_saved_qbt_url && qbt_url != "http://127.0.0.1:8080")
                {
                    "qbittorrent".to_string()
                } else {
                    "builtin".to_string()
                }
            });

        let default_download_dir = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'default_download_dir'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or_default();

        let subtitle_language = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'subtitle_language'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "Arabic,English".to_string());

        let auto_download_subtitles = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'auto_download_subtitles'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .map(|v| v == "true")
            .unwrap_or(true);

        let subtitle_download_mode = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'subtitle_download_mode'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .filter(|s| s == "both" || s == "fallback")
            .unwrap_or_else(|| "both".to_string());

        let mut subdl_api_key = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'subdl_api_key'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or_default();

        let dl_speed_limit_kbps = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'dl_speed_limit_kbps'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .and_then(|s| s.trim().parse::<u32>().ok())
            .unwrap_or(0);

        let ul_speed_limit_kbps = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'ul_speed_limit_kbps'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .and_then(|s| s.trim().parse::<u32>().ok())
            .unwrap_or(0);

        let speed_profile = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'speed_profile'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .filter(|s| s == "low" || s == "medium" || s == "high")
            .unwrap_or_else(|| "high".to_string());

        let read_u32 = |key: &str, default: u32| -> Result<u32, String> {
            conn.query_row(
                "SELECT value FROM settings WHERE key = ?1",
                params![key],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .and_then(|s| s.trim().parse::<u32>().ok())
            .map_or(Ok(default), Ok)
        };

        let speed_low_dl_kbps = read_u32("speed_low_dl_kbps", 256)?;
        let speed_low_ul_kbps = read_u32("speed_low_ul_kbps", 256)?;
        let speed_medium_dl_kbps = read_u32("speed_medium_dl_kbps", 2048)?;
        let speed_medium_ul_kbps = read_u32("speed_medium_ul_kbps", 2048)?;
        let speed_high_dl_kbps = read_u32("speed_high_dl_kbps", dl_speed_limit_kbps)?;
        let speed_high_ul_kbps = read_u32("speed_high_ul_kbps", ul_speed_limit_kbps)?;

        let close_to_tray = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'close_to_tray'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .map(|v| v != "false")
            .unwrap_or(true);

        let torznab_url = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'torznab_url'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or_default();

        let torznab_api_key = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'torznab_api_key'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or_default();

        let notification_quality = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'notification_quality'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "any".to_string());

        let show_mood_filter = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'show_mood_filter'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .map(|v| v == "true")
            .unwrap_or(false);

        let auto_notify_up_next = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'auto_notify_up_next'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .map(|v| v == "true")
            .unwrap_or(false);

        let stremio_addons: Vec<crate::models::StremioAddonConfig> = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'stremio_addons'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default();

        // Built-in player subtitle style (C5); missing keys use the mpv defaults.
        let read_setting = |key: &str| -> Result<Option<String>, String> {
            conn.query_row(
                "SELECT value FROM settings WHERE key = ?1",
                params![key],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())
        };
        let subtitle_font = read_setting("subtitle_font")?.unwrap_or_default();
        let subtitle_font_size = read_setting("subtitle_font_size")?
            .and_then(|v| v.trim().parse::<u32>().ok())
            .unwrap_or(38);
        let subtitle_color = read_setting("subtitle_color")?.unwrap_or_else(|| "#ffffff".to_string());
        let subtitle_outline_size = read_setting("subtitle_outline_size")?
            .and_then(|v| v.trim().parse::<f64>().ok())
            .unwrap_or(1.65);
        let subtitle_outline_color =
            read_setting("subtitle_outline_color")?.unwrap_or_else(|| "#000000".to_string());
        let subtitle_background_color =
            read_setting("subtitle_background_color")?.unwrap_or_else(|| "#000000".to_string());
        let subtitle_background_opacity = read_setting("subtitle_background_opacity")?
            .and_then(|v| v.trim().parse::<u32>().ok())
            .unwrap_or(69);
        let subtitle_position = read_setting("subtitle_position")?
            .and_then(|v| v.trim().parse::<u32>().ok())
            .unwrap_or(100);
        let subtitle_bold = read_setting("subtitle_bold")?
            .map(|v| v.trim() == "true")
            .unwrap_or(false);
        let subtitle_italic = read_setting("subtitle_italic")?
            .map(|v| v.trim() == "true")
            .unwrap_or(false);
        let subtitle_ass_override =
            read_setting("subtitle_ass_override")?.unwrap_or_else(|| "force".to_string());

        // Built-in player shortcut overrides (D1); a missing/corrupt value means "all defaults".
        let player_shortcuts: std::collections::BTreeMap<String, String> = read_setting("player_shortcuts")?
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default();
        // Built-in player mouse & wheel bindings (E1); a missing/corrupt value
        // is filled with the defaults by sanitize_player_mouse_buttons below.
        let player_mouse_buttons: std::collections::BTreeMap<String, String> =
            read_setting("player_mouse_buttons")?
                .and_then(|raw| serde_json::from_str(&raw).ok())
                .unwrap_or_default();

        if let Some(ref shared) = shared_keys {
            if !shared.gemini_api_key.trim().is_empty() {
                gemini_api_key = shared.gemini_api_key.clone();
            }
            if !shared.subdl_api_key.trim().is_empty() {
                subdl_api_key = shared.subdl_api_key.clone();
            }
        }

        let mut settings = AppSettings {
            tmdb_api_key,
            use_custom_tmdb_key,
            player_path,
            player_mode,
            auto_apply_folder_posters,
            gemini_api_key,
            gemini_model,
            torrent_engine,
            default_download_dir,
            dl_speed_limit_kbps,
            ul_speed_limit_kbps,
            speed_profile,
            speed_low_dl_kbps,
            speed_low_ul_kbps,
            speed_medium_dl_kbps,
            speed_medium_ul_kbps,
            speed_high_dl_kbps,
            speed_high_ul_kbps,
            close_to_tray,
            torznab_url,
            torznab_api_key,
            qbt_url,
            qbt_username,
            qbt_password,
            subtitle_language,
            auto_download_subtitles,
            subtitle_download_mode,
            subtitle_font,
            subtitle_font_size,
            subtitle_color,
            subtitle_outline_size,
            subtitle_outline_color,
            subtitle_background_color,
            subtitle_background_opacity,
            subtitle_position,
            subtitle_bold,
            subtitle_italic,
            subtitle_ass_override,
            subdl_api_key,
            notification_quality,
            show_mood_filter,
            auto_notify_up_next,
            stremio_addons,
            player_shortcuts,
            player_mouse_buttons,
        };
        settings.sanitize_subtitle_style();
        settings.sanitize_player_shortcuts();
        settings.sanitize_player_mouse_buttons();
        Ok(settings)
    }

    pub fn save_settings(&self, settings: &AppSettings) -> Result<(), String> {
        // Normalise the subtitle style and shortcut overrides so the database
        // only holds valid values.
        let mut sanitized = settings.clone();
        sanitized.sanitize_subtitle_style();
        sanitized.sanitize_player_shortcuts();
        sanitized.sanitize_player_mouse_buttons();
        let settings = &sanitized;
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('tmdb_api_key', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![settings.tmdb_api_key.trim()],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('use_custom_tmdb_key', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![if settings.use_custom_tmdb_key { "true" } else { "false" }],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('player_path', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![settings.player_path.trim()],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('player_mode', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![if settings.player_mode == "builtin" {
                "builtin"
            } else {
                "external"
            }],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('auto_apply_folder_posters', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![if settings.auto_apply_folder_posters { "true" } else { "false" }],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('gemini_api_key', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![settings.gemini_api_key.trim()],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('gemini_model', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![settings.gemini_model.trim()],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('torrent_engine', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![if settings.torrent_engine.trim() == "qbittorrent" { "qbittorrent" } else { "builtin" }],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('default_download_dir', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![settings.default_download_dir.trim()],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('qbt_url', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![settings.qbt_url.trim().trim_end_matches('/')],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('qbt_username', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![settings.qbt_username.trim()],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('qbt_password', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![settings.qbt_password],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('subtitle_language', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![settings.subtitle_language.trim()],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('auto_download_subtitles', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![if settings.auto_download_subtitles { "true" } else { "false" }],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('subtitle_download_mode', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![settings.subtitle_download_mode.trim()],
        )
        .map_err(|e| e.to_string())?;
        let subtitle_style = [
            ("subtitle_font", settings.subtitle_font.clone()),
            ("subtitle_font_size", settings.subtitle_font_size.to_string()),
            ("subtitle_color", settings.subtitle_color.clone()),
            ("subtitle_outline_size", format!("{:.2}", settings.subtitle_outline_size)),
            ("subtitle_outline_color", settings.subtitle_outline_color.clone()),
            ("subtitle_background_color", settings.subtitle_background_color.clone()),
            (
                "subtitle_background_opacity",
                settings.subtitle_background_opacity.to_string(),
            ),
            ("subtitle_position", settings.subtitle_position.to_string()),
            (
                "subtitle_bold",
                if settings.subtitle_bold { "true" } else { "false" }.to_string(),
            ),
            (
                "subtitle_italic",
                if settings.subtitle_italic { "true" } else { "false" }.to_string(),
            ),
            ("subtitle_ass_override", settings.subtitle_ass_override.clone()),
        ];
        for (key, value) in subtitle_style {
            conn.execute(
                "INSERT INTO settings (key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![key, value],
            )
            .map_err(|e| e.to_string())?;
        }
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('subdl_api_key', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![settings.subdl_api_key.trim()],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('dl_speed_limit_kbps', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![settings.dl_speed_limit_kbps.to_string()],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('ul_speed_limit_kbps', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![settings.ul_speed_limit_kbps.to_string()],
        )
        .map_err(|e| e.to_string())?;
        let prof = match settings.speed_profile.trim() {
            "low" => "low",
            "medium" => "medium",
            _ => "high",
        };
        for (k, v) in [
            ("speed_profile", prof.to_string()),
            ("speed_low_dl_kbps", settings.speed_low_dl_kbps.to_string()),
            ("speed_low_ul_kbps", settings.speed_low_ul_kbps.to_string()),
            ("speed_medium_dl_kbps", settings.speed_medium_dl_kbps.to_string()),
            ("speed_medium_ul_kbps", settings.speed_medium_ul_kbps.to_string()),
            ("speed_high_dl_kbps", settings.speed_high_dl_kbps.to_string()),
            ("speed_high_ul_kbps", settings.speed_high_ul_kbps.to_string()),
        ] {
            conn.execute(
                "INSERT INTO settings (key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![k, v],
            )
            .map_err(|e| e.to_string())?;
        }
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('close_to_tray', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![if settings.close_to_tray { "true" } else { "false" }],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('torznab_url', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![settings.torznab_url.trim().trim_end_matches('/')],
        )
        .map_err(|e| e.to_string())?;
        let stremio_json = serde_json::to_string(&settings.stremio_addons).unwrap_or_else(|_| "[]".to_string());
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('stremio_addons', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![stremio_json],
        )
        .map_err(|e| e.to_string())?;
        let shortcuts_json =
            serde_json::to_string(&settings.player_shortcuts).unwrap_or_else(|_| "{}".to_string());
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('player_shortcuts', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![shortcuts_json],
        )
        .map_err(|e| e.to_string())?;
        let mouse_json = serde_json::to_string(&settings.player_mouse_buttons)
            .unwrap_or_else(|_| "{}".to_string());
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('player_mouse_buttons', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![mouse_json],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('torznab_api_key', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![settings.torznab_api_key.trim()],
        )
        .map_err(|e| e.to_string())?;
        let nq = match settings.notification_quality.trim() {
            "720p+" | "1080p+" | "1080p" | "2160p" | "720p" => settings.notification_quality.trim(),
            _ => "any",
        };
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('notification_quality', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![nq],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('show_mood_filter', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![if settings.show_mood_filter { "true" } else { "false" }],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('auto_notify_up_next', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![if settings.auto_notify_up_next { "true" } else { "false" }],
        )
        .map_err(|e| e.to_string())?;

        if let Some(ref sk_path) = self.shared_keys_path {
            let shared = crate::profiles::SharedApiKeys {
                tmdb_api_key: settings.tmdb_api_key.trim().to_string(),
                use_custom_tmdb_key: Some(settings.use_custom_tmdb_key),
                gemini_api_key: settings.gemini_api_key.trim().to_string(),
                subdl_api_key: settings.subdl_api_key.trim().to_string(),
            };
            let _ = crate::profiles::write_shared_keys(sk_path, &shared);
        }

        Ok(())
    }

    pub fn mark_file_has_subtitles(&self, _media_id: i64, file_path: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE media_files SET has_subtitles = 1 WHERE file_path = ?1",
            params![file_path],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_torrent_match(&self, hash: &str) -> Result<Option<TorrentMatch>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT hash, tmdb_id, imdb_id, media_type, title, year, director, genres_json, poster_local_path, rating, runtime, resolution, is_media, media_item_id, files_checked
             FROM torrent_matches WHERE hash = ?1",
            params![hash],
            |row| {
                let genres_json: String = row.get(7)?;
                let genres: Vec<String> = serde_json::from_str(&genres_json).unwrap_or_default();
                let is_media_int: i64 = row.get(12)?;
                let files_checked_int: i64 = row.get(14)?;
                Ok(TorrentMatch {
                    hash: row.get(0)?,
                    tmdb_id: row.get(1)?,
                    imdb_id: row.get(2)?,
                    media_type: row.get(3)?,
                    title: row.get(4)?,
                    year: row.get(5)?,
                    director: row.get(6)?,
                    genres,
                    poster_local_path: row.get(8)?,
                    rating: row.get(9)?,
                    runtime: row.get(10)?,
                    resolution: row.get(11)?,
                    is_media: is_media_int != 0,
                    media_item_id: row.get(13)?,
                    files_checked: files_checked_int != 0,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn delete_torrent_match(&self, hash: &str) -> Result<usize, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let deleted = conn
            .execute(
                "DELETE FROM torrent_matches WHERE LOWER(hash) = LOWER(?1)",
                params![hash],
            )
            .map_err(|e| e.to_string())?;
        Ok(deleted)
    }

    pub fn clear_unmatched_torrent_matches(&self) -> Result<usize, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let deleted = conn
            .execute(
                "DELETE FROM torrent_matches WHERE is_media = 1 AND tmdb_id IS NULL AND imdb_id IS NULL",
                [],
            )
            .map_err(|e| e.to_string())?;
        Ok(deleted)
    }

    pub fn upsert_torrent_match(&self, m: &TorrentMatch) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let genres_json = serde_json::to_string(&m.genres).unwrap_or_else(|_| "[]".to_string());
        conn.execute(
            "INSERT INTO torrent_matches (hash, tmdb_id, imdb_id, media_type, title, year, director, genres_json, poster_local_path, rating, runtime, resolution, is_media, media_item_id, files_checked, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)
             ON CONFLICT(hash) DO UPDATE SET
               tmdb_id = COALESCE(excluded.tmdb_id, torrent_matches.tmdb_id),
               imdb_id = COALESCE(excluded.imdb_id, torrent_matches.imdb_id),
               media_type = excluded.media_type,
               title = excluded.title,
               year = excluded.year,
               director = excluded.director,
               genres_json = excluded.genres_json,
               poster_local_path = excluded.poster_local_path,
               rating = excluded.rating,
               runtime = excluded.runtime,
               resolution = excluded.resolution,
               is_media = excluded.is_media,
               media_item_id = excluded.media_item_id,
               files_checked = excluded.files_checked,
               updated_at = excluded.updated_at",
            params![
                m.hash,
                m.tmdb_id,
                m.imdb_id,
                m.media_type,
                m.title,
                m.year,
                m.director,
                genres_json,
                m.poster_local_path,
                m.rating,
                m.runtime,
                m.resolution,
                if m.is_media { 1 } else { 0 },
                m.media_item_id,
                if m.files_checked { 1 } else { 0 },
                now
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn upsert_direct_download(&self, r: &DirectDownloadRecord) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO direct_downloads (hash, url, headers_json, title, year, media_type, tmdb_id, save_path, out_path, total_size, downloaded, state, chunk_size, completed_json, etag, last_modified, added_on, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)
             ON CONFLICT(hash) DO UPDATE SET
               url = excluded.url,
               headers_json = excluded.headers_json,
               title = excluded.title,
               year = excluded.year,
               media_type = excluded.media_type,
               tmdb_id = excluded.tmdb_id,
               save_path = excluded.save_path,
               out_path = excluded.out_path,
               total_size = excluded.total_size,
               downloaded = excluded.downloaded,
               state = excluded.state,
               chunk_size = excluded.chunk_size,
               completed_json = excluded.completed_json,
               etag = excluded.etag,
               last_modified = excluded.last_modified,
               added_on = excluded.added_on,
               updated_at = excluded.updated_at",
            params![
                r.hash,
                r.url,
                r.headers_json,
                r.title,
                r.year,
                r.media_type,
                r.tmdb_id,
                r.save_path,
                r.out_path,
                r.total_size,
                r.downloaded,
                r.state,
                r.chunk_size,
                r.completed_json,
                r.etag,
                r.last_modified,
                r.added_on,
                r.updated_at,
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_direct_downloads(&self) -> Result<Vec<DirectDownloadRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT hash, url, headers_json, title, year, media_type, tmdb_id, save_path, out_path,
                        total_size, downloaded, state, chunk_size, completed_json, etag, last_modified,
                        added_on, updated_at
                 FROM direct_downloads ORDER BY added_on DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok(DirectDownloadRecord {
                    hash: row.get(0)?,
                    url: row.get(1)?,
                    headers_json: row.get(2)?,
                    title: row.get(3)?,
                    year: row.get(4)?,
                    media_type: row.get(5)?,
                    tmdb_id: row.get(6)?,
                    save_path: row.get(7)?,
                    out_path: row.get(8)?,
                    total_size: row.get(9)?,
                    downloaded: row.get(10)?,
                    state: row.get(11)?,
                    chunk_size: row.get(12)?,
                    completed_json: row.get(13)?,
                    etag: row.get(14)?,
                    last_modified: row.get(15)?,
                    added_on: row.get(16)?,
                    updated_at: row.get(17)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn delete_direct_download(&self, hash: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM direct_downloads WHERE hash = ?1",
            params![hash],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn update_torrent_classification(
        &self,
        hash: &str,
        is_media: bool,
        media_type: Option<&str>,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        if let Some(mt) = media_type {
            conn.execute(
                "UPDATE torrent_matches SET is_media = ?1, media_type = ?2, files_checked = 1 WHERE hash = ?3",
                params![if is_media { 1 } else { 0 }, mt, hash],
            )
            .map_err(|e| e.to_string())?;
        } else {
            conn.execute(
                "UPDATE torrent_matches SET is_media = ?1, files_checked = 1 WHERE hash = ?2",
                params![if is_media { 1 } else { 0 }, hash],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn set_torrent_type(
        &self,
        hash: &str,
        title: &str,
        media_type: &str,
    ) -> Result<(), String> {
        let is_media = media_type == "movie" || media_type == "tv";
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO torrent_matches (hash, tmdb_id, media_type, title, year, director, genres_json, poster_local_path, rating, runtime, resolution, is_media, media_item_id, files_checked, updated_at)
             VALUES (?1, NULL, ?2, ?3, NULL, NULL, '[]', NULL, NULL, NULL, NULL, ?4, NULL, 1, ?5)
             ON CONFLICT(hash) DO UPDATE SET
               media_type = excluded.media_type,
               title = CASE WHEN excluded.title != '' THEN excluded.title ELSE torrent_matches.title END,
               is_media = excluded.is_media,
               files_checked = 1,
               updated_at = excluded.updated_at",
            params![hash, media_type, title, if is_media { 1 } else { 0 }, now],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_want_to_download(&self) -> Result<Vec<WantToDownloadItem>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, tmdb_id, imdb_id, external_key, media_type, title, year, director, genres_json, runtime, poster_local_path, overview, preferred_quality, added_at, is_available, available_at, notified_read, last_seen_season, last_seen_episode, latest_release_label, notified_cleared, original_language, origin_country_json
                 FROM want_to_download
                 ORDER BY id DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                let genres_json: String = row.get(8)?;
                let genres: Vec<String> = serde_json::from_str(&genres_json).unwrap_or_default();
                let is_avail: i64 = row.get(14)?;
                let is_read: i64 = row.get(16)?;
                let is_cleared: i64 = row.get(20)?;
                let origin_country_str: Option<String> = row.get(22)?;
                Ok(WantToDownloadItem {
                    id: row.get(0)?,
                    tmdb_id: row.get(1)?,
                    imdb_id: row.get(2)?,
                    external_key: row.get(3)?,
                    media_type: row.get(4)?,
                    title: row.get(5)?,
                    year: row.get(6)?,
                    director: row.get(7)?,
                    genres,
                    runtime: row.get(9)?,
                    poster_local_path: row.get(10)?,
                    overview: row.get(11)?,
                    preferred_quality: row.get(12)?,
                    added_at: row.get(13)?,
                    is_available: is_avail != 0,
                    available_at: row.get(15)?,
                    notified_read: is_read != 0,
                    notified_cleared: is_cleared != 0,
                    last_seen_season: row.get(17)?,
                    last_seen_episode: row.get(18)?,
                    latest_release_label: row.get(19)?,
                    original_language: row.get(21)?,
                    origin_country: origin_country_str
                        .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
                        .unwrap_or_default(),
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn set_want_to_download_tv_progress(
        &self,
        tmdb_id: i64,
        media_type: &str,
        season: i32,
        episode: i32,
        label: &str,
        mark_read: bool,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let prev: Option<(Option<i32>, Option<i32>)> = conn
            .query_row(
                "SELECT last_seen_season, last_seen_episode FROM want_to_download WHERE tmdb_id = ?1 AND media_type = ?2",
                params![tmdb_id, media_type],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .ok();

        let is_newer = match prev {
            Some((Some(ps), Some(pe))) => (season, episode) > (ps, pe),
            Some((None, _)) | Some((_, None)) => true,
            None => false,
        };

        let now = Utc::now().to_rfc3339();
        if is_newer {
            conn.execute(
                "UPDATE want_to_download
                 SET is_available = 1,
                     available_at = ?1,
                     last_seen_season = ?2,
                     last_seen_episode = ?3,
                     latest_release_label = ?4,
                     notified_read = ?5,
                     notified_cleared = ?5
                 WHERE tmdb_id = ?6 AND media_type = ?7",
                params![
                    now,
                    season,
                    episode,
                    label,
                    if mark_read { 1 } else { 0 },
                    tmdb_id,
                    media_type
                ],
            )
            .map_err(|e| e.to_string())?;
        } else {
            conn.execute(
                "UPDATE want_to_download
                 SET is_available = 1,
                     available_at = COALESCE(available_at, ?1),
                     notified_read = CASE WHEN ?4 = 1 THEN 1 ELSE notified_read END,
                     notified_cleared = CASE WHEN ?4 = 1 THEN 1 ELSE notified_cleared END
                 WHERE tmdb_id = ?2 AND media_type = ?3",
                params![now, tmdb_id, media_type, if mark_read { 1 } else { 0 }],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn set_want_to_download_availability(
        &self,
        tmdb_id: i64,
        media_type: &str,
        available: bool,
        baseline_only: bool,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        if available {
            if baseline_only {
                conn.execute(
                    "UPDATE want_to_download
                     SET is_available = 1,
                         available_at = COALESCE(available_at, ?1),
                         notified_read = 1,
                         notified_cleared = 1
                     WHERE tmdb_id = ?2 AND media_type = ?3",
                    params![now, tmdb_id, media_type],
                )
                .map_err(|e| e.to_string())?;
            } else {
                conn.execute(
                    "UPDATE want_to_download
                     SET is_available = 1,
                         available_at = COALESCE(available_at, ?1),
                         notified_read = CASE WHEN is_available = 0 THEN 0 ELSE notified_read END,
                         notified_cleared = CASE WHEN is_available = 0 THEN 0 ELSE notified_cleared END
                     WHERE tmdb_id = ?2 AND media_type = ?3",
                    params![now, tmdb_id, media_type],
                )
                .map_err(|e| e.to_string())?;
            }
        } else {
            conn.execute(
                "UPDATE want_to_download
                 SET is_available = 0,
                     available_at = NULL,
                     notified_read = 0,
                     notified_cleared = 0,
                     latest_release_label = NULL
                 WHERE tmdb_id = ?1 AND media_type = ?2",
                params![tmdb_id, media_type],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn mark_wishlist_notification_read(
        &self,
        tmdb_id: Option<i64>,
        media_type: Option<&str>,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        match (tmdb_id, media_type) {
            (Some(id), Some(mt)) => {
                conn.execute(
                    "UPDATE want_to_download SET notified_read = 1 WHERE tmdb_id = ?1 AND media_type = ?2",
                    params![id, mt],
                )
                .map_err(|e| e.to_string())?;
            }
            _ => {
                conn.execute(
                    "UPDATE want_to_download SET notified_read = 1 WHERE is_available = 1",
                    [],
                )
                .map_err(|e| e.to_string())?;
            }
        }
        Ok(())
    }

    pub fn clear_want_to_download_notification(
        &self,
        tmdb_id: Option<i64>,
        media_type: Option<&str>,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        match (tmdb_id, media_type) {
            (Some(id), Some(mt)) => {
                conn.execute(
                    "UPDATE want_to_download SET notified_cleared = 1, notified_read = 1 WHERE tmdb_id = ?1 AND media_type = ?2",
                    params![id, mt],
                )
                .map_err(|e| e.to_string())?;
            }
            _ => {
                conn.execute(
                    "UPDATE want_to_download SET notified_cleared = 1, notified_read = 1 WHERE is_available = 1",
                    [],
                )
                .map_err(|e| e.to_string())?;
            }
        }
        Ok(())
    }

    pub fn upsert_want_to_download(&self, item: &WantToDownloadItem) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let genres_json = serde_json::to_string(&item.genres).unwrap_or_else(|_| "[]".to_string());
        let origin_country_json = if item.origin_country.is_empty() {
            "[]".to_string()
        } else {
            serde_json::to_string(&item.origin_country).unwrap_or_else(|_| "[]".to_string())
        };
        let ext_key = item
            .external_key
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| {
                item.imdb_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|id| format!("imdb:{}", id))
            })
            .or_else(|| item.tmdb_id.map(|id| format!("tmdb:{}", id)))
            .unwrap_or_else(|| {
                format!(
                    "title:{}:{}",
                    item.title.trim().to_lowercase(),
                    item.year.unwrap_or(0)
                )
            });
        conn.execute(
            "INSERT INTO want_to_download (tmdb_id, imdb_id, external_key, media_type, title, year, director, genres_json, runtime, poster_local_path, overview, preferred_quality, added_at, original_language, origin_country_json)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
             ON CONFLICT(external_key, media_type) DO UPDATE SET
               tmdb_id = COALESCE(excluded.tmdb_id, want_to_download.tmdb_id),
               imdb_id = COALESCE(excluded.imdb_id, want_to_download.imdb_id),
               title = excluded.title,
               year = COALESCE(excluded.year, want_to_download.year),
               director = COALESCE(excluded.director, want_to_download.director),
               genres_json = CASE WHEN excluded.genres_json != '[]' THEN excluded.genres_json ELSE want_to_download.genres_json END,
               runtime = COALESCE(excluded.runtime, want_to_download.runtime),
               poster_local_path = COALESCE(excluded.poster_local_path, want_to_download.poster_local_path),
               overview = COALESCE(excluded.overview, want_to_download.overview),
               preferred_quality = COALESCE(excluded.preferred_quality, want_to_download.preferred_quality),
               original_language = COALESCE(excluded.original_language, want_to_download.original_language),
               origin_country_json = CASE WHEN excluded.origin_country_json != '[]' THEN excluded.origin_country_json ELSE want_to_download.origin_country_json END",
            params![
                item.tmdb_id,
                item.imdb_id,
                ext_key,
                item.media_type,
                item.title,
                item.year,
                item.director,
                genres_json,
                item.runtime,
                item.poster_local_path,
                item.overview,
                item.preferred_quality,
                now,
                item.original_language,
                origin_country_json
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn remove_want_to_download(&self, tmdb_id: i64, media_type: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM want_to_download WHERE tmdb_id = ?1 AND media_type = ?2",
            params![tmdb_id, media_type],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn is_in_want_to_download(&self, tmdb_id: i64, media_type: &str) -> bool {
        let Ok(conn) = self.conn.lock() else {
            return false;
        };
        conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM want_to_download WHERE tmdb_id = ?1 AND media_type = ?2)",
            params![tmdb_id, media_type],
            |r| r.get::<_, bool>(0),
        )
        .unwrap_or(false)
    }

    pub fn is_in_want_to_download_by_key(&self, external_key: &str, media_type: &str) -> bool {
        let Ok(conn) = self.conn.lock() else {
            return false;
        };
        conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM want_to_download WHERE external_key = ?1 AND media_type = ?2)",
            params![external_key, media_type],
            |r| r.get::<_, bool>(0),
        )
        .unwrap_or(false)
    }

    pub fn find_library_id_by_tmdb(&self, tmdb_id: i64, media_type: &str) -> Option<i64> {
        let Ok(conn) = self.conn.lock() else {
            return None;
        };
        conn.query_row(
            "SELECT id FROM media_items WHERE tmdb_id = ?1 AND media_type = ?2 LIMIT 1",
            params![tmdb_id, media_type],
            |r| r.get::<_, i64>(0),
        )
        .ok()
    }

    pub fn find_media_item_by_external_ids(
        &self,
        imdb_id: Option<&str>,
        tmdb_id: Option<i64>,
        external_id: Option<&str>,
        title: Option<&str>,
        year: Option<i32>,
        media_type: &str,
    ) -> Option<i64> {
        let Ok(conn) = self.conn.lock() else {
            return None;
        };
        if let Some(imdb) = imdb_id.map(str::trim).filter(|s| !s.is_empty()) {
            if let Ok(id) = conn.query_row(
                "SELECT id FROM media_items WHERE LOWER(imdb_id) = LOWER(?1) AND media_type = ?2 LIMIT 1",
                params![imdb, media_type],
                |r| r.get::<_, i64>(0),
            ) {
                return Some(id);
            }
        }
        if let Some(tid) = tmdb_id {
            if let Ok(id) = conn.query_row(
                "SELECT id FROM media_items WHERE tmdb_id = ?1 AND media_type = ?2 LIMIT 1",
                params![tid, media_type],
                |r| r.get::<_, i64>(0),
            ) {
                return Some(id);
            }
        }
        if let Some(ext) = external_id.map(str::trim).filter(|s| !s.is_empty()) {
            if let Ok(id) = conn.query_row(
                "SELECT id FROM media_items WHERE external_id = ?1 AND media_type = ?2 LIMIT 1",
                params![ext, media_type],
                |r| r.get::<_, i64>(0),
            ) {
                return Some(id);
            }
        }
        if let Some(t) = title.map(str::trim).filter(|s| !s.is_empty()) {
            if let Ok(id) = conn.query_row(
                "SELECT id FROM media_items
                 WHERE LOWER(title) = LOWER(?1)
                   AND media_type = ?2
                   AND (?3 IS NULL OR year = ?3)
                 LIMIT 1",
                params![t, media_type, year],
                |r| r.get::<_, i64>(0),
            ) {
                return Some(id);
            }
        }
        None
    }

    pub fn attach_external_ids(
        &self,
        media_id: i64,
        imdb_id: Option<&str>,
        tmdb_id: Option<i64>,
        external_id: Option<&str>,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let trimmed_imdb = imdb_id.map(str::trim).filter(|s| !s.is_empty());
        let trimmed_ext = external_id.map(str::trim).filter(|s| !s.is_empty());
        conn.execute(
            "UPDATE media_items
             SET imdb_id = COALESCE(imdb_id, ?1),
                 tmdb_id = COALESCE(tmdb_id, ?2),
                 external_id = COALESCE(external_id, ?3)
             WHERE id = ?4",
            params![trimmed_imdb, tmdb_id, trimmed_ext, media_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn find_discover_library_state(
        &self,
        tmdb_id: i64,
        media_type: &str,
    ) -> (Option<i64>, bool, Option<String>, bool, Option<String>, Option<String>) {
        let Ok(conn) = self.conn.lock() else {
            return (None, false, None, false, None, None);
        };
        conn.query_row(
            "SELECT m.id,
                    (SELECT COUNT(*) FROM media_files mf WHERE mf.media_item_id = m.id) > 0,
                    m.track_status,
                    m.want_to_watch,
                    m.planned_priority,
                    m.tier
             FROM media_items m
             WHERE m.tmdb_id = ?1 AND m.media_type = ?2
             LIMIT 1",
            params![tmdb_id, media_type],
            |r| {
                let id: i64 = r.get(0)?;
                let on_disk: bool = r.get::<_, i64>(1)? > 0;
                let ts: Option<String> = r.get(2)?;
                let wtw: i64 = r.get(3)?;
                let prio: Option<String> = r.get(4)?;
                let tier: Option<String> = r.get(5)?;
                let want_to_watch = wtw != 0 || ts.as_deref() == Some("planned");
                Ok((Some(id), on_disk, ts, want_to_watch, prio, tier))
            },
        )
        .unwrap_or((None, false, None, false, None, None))
    }

    pub fn find_media_item_by_torrent_path(
        &self,
        hash: &str,
        content_path: &str,
        resolution: Option<String>,
    ) -> Result<Option<TorrentMatch>, String> {
        let norm = content_path.trim().trim_end_matches(['\\', '/']);
        if norm.is_empty() {
            return Ok(None);
        }
        let prefix_win = format!("{}\\%", norm);
        let prefix_unix = format!("{}/%", norm);
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        // Never treat a watched folder root as a single torrent's content path
        let is_watched_root: bool = conn
            .query_row(
                "SELECT EXISTS(
                    SELECT 1 FROM watched_folders
                    WHERE LOWER(RTRIM(RTRIM(path, '\\'), '/')) = LOWER(?1)
                )",
                params![norm],
                |row| row.get(0),
            )
            .unwrap_or(false);
        if is_watched_root {
            return Ok(None);
        }
        conn.query_row(
            "SELECT mi.id, mi.tmdb_id, mi.imdb_id, mi.media_type, mi.title, mi.year, mi.director, mi.genres_json, mi.poster_local_path, mi.rating, mi.runtime
             FROM media_files mf
             JOIN media_items mi ON mi.id = mf.media_item_id
             WHERE LOWER(mf.file_path) = LOWER(?1)
                OR LOWER(mf.file_path) LIKE LOWER(?2)
                OR LOWER(mf.file_path) LIKE LOWER(?3)
             LIMIT 1",
            params![norm, prefix_win, prefix_unix],
            |row| {
                let genres_json: String = row.get(7)?;
                let genres: Vec<String> = serde_json::from_str(&genres_json).unwrap_or_default();
                Ok(TorrentMatch {
                    hash: hash.to_string(),
                    tmdb_id: row.get(1)?,
                    imdb_id: row.get(2)?,
                    media_type: row.get(3)?,
                    title: row.get(4)?,
                    year: row.get(5)?,
                    director: row.get(6)?,
                    genres,
                    poster_local_path: row.get(8)?,
                    rating: row.get(9)?,
                    runtime: row.get(10)?,
                    resolution: resolution.clone(),
                    is_media: true,
                    media_item_id: Some(row.get(0)?),
                    files_checked: true,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn list_folders(&self) -> Result<Vec<WatchedFolder>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT id, path, media_hint, created_at FROM watched_folders ORDER BY id ASC")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok(WatchedFolder {
                    id: row.get(0)?,
                    path: row.get(1)?,
                    media_hint: row.get(2)?,
                    created_at: row.get(3)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn add_folder(&self, path: &str, media_hint: &str) -> Result<WatchedFolder, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO watched_folders (path, media_hint, created_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(path) DO UPDATE SET media_hint = excluded.media_hint",
            params![path, media_hint, now],
        )
        .map_err(|e| e.to_string())?;

        conn.query_row(
            "SELECT id, path, media_hint, created_at FROM watched_folders WHERE path = ?1",
            params![path],
            |row| {
                Ok(WatchedFolder {
                    id: row.get(0)?,
                    path: row.get(1)?,
                    media_hint: row.get(2)?,
                    created_at: row.get(3)?,
                })
            },
        )
        .map_err(|e| e.to_string())
    }

    pub fn remove_folder(&self, folder_id: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM watched_folders WHERE id = ?1", params![folder_id])
            .map_err(|e| e.to_string())?;
        // Only prune completely untracked orphaned media_items
        prune_untracked_orphans(&conn)?;
        Ok(())
    }

    pub fn reset_library(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM media_files", [])
            .map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM ignored_paths", [])
            .map_err(|e| e.to_string())?;
        // Preserve tracked titles (they remain in tracker as Not on Disk)
        prune_untracked_orphans(&conn)?;
        Ok(())
    }

    pub fn is_path_ignored(&self, file_path: &str) -> bool {
        let Ok(conn) = self.conn.lock() else {
            return false;
        };
        conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM ignored_paths WHERE file_path = ?1)",
            params![file_path],
            |r| r.get::<_, bool>(0),
        )
        .unwrap_or(false)
    }

    pub fn list_ignored_paths(&self) -> Result<Vec<IgnoredPathItem>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT file_path, title, created_at
                 FROM ignored_paths
                 ORDER BY created_at DESC, file_path ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        let mut items = Vec::new();
        for row in rows {
            let (file_path, title, created_at) = row.map_err(|e| e.to_string())?;
            let file_name = std::path::Path::new(&file_path)
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| file_path.clone());
            items.push(IgnoredPathItem {
                file_path,
                file_name,
                title,
                created_at,
            });
        }
        Ok(items)
    }

    pub fn unignore_path(&self, file_path: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM ignored_paths WHERE file_path = ?1",
            params![file_path],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn unignore_all_paths(&self) -> Result<usize, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM ignored_paths", [])
            .map_err(|e| e.to_string())
    }

    pub fn list_media_file_paths(&self, media_ids: &[i64]) -> Result<Vec<String>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT file_path FROM media_files WHERE media_item_id = ?1")
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for &id in media_ids {
            let rows = stmt
                .query_map(params![id], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            for row in rows {
                out.push(row.map_err(|e| e.to_string())?);
            }
        }
        Ok(out)
    }

    pub fn unignore_path_prefix(&self, path: &str) -> Result<(), String> {
        let norm = path.trim().trim_end_matches(['\\', '/']);
        if norm.is_empty() {
            return Ok(());
        }
        let prefix_win = format!("{}\\%", norm);
        let prefix_unix = format!("{}/%", norm);
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM ignored_paths
             WHERE LOWER(file_path) = LOWER(?1)
                OR LOWER(file_path) LIKE LOWER(?2)
                OR LOWER(file_path) LIKE LOWER(?3)",
            params![norm, prefix_win, prefix_unix],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn remove_media_items(&self, media_ids: &[i64], ignore_files: bool) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();

        for &id in media_ids {
            if ignore_files {
                let mut stmt = conn
                    .prepare(
                        "SELECT mf.file_path, mi.title
                         FROM media_files mf
                         LEFT JOIN media_items mi ON mi.id = mf.media_item_id
                         WHERE mf.media_item_id = ?1",
                    )
                    .map_err(|e| e.to_string())?;
                let paths = stmt
                    .query_map(params![id], |r| {
                        Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
                    })
                    .map_err(|e| e.to_string())?;
                let mut to_ignore = Vec::new();
                for p in paths {
                    to_ignore.push(p.map_err(|e| e.to_string())?);
                }
                drop(stmt);
                for (p, title) in to_ignore {
                    conn.execute(
                        "INSERT OR IGNORE INTO ignored_paths (file_path, created_at, title)
                         VALUES (?1, ?2, ?3)",
                        params![p, now, title],
                    )
                    .map_err(|e| e.to_string())?;
                }
            }
            conn.execute(
                "UPDATE torrent_matches SET media_item_id = NULL WHERE media_item_id = ?1",
                params![id],
            )
            .map_err(|e| e.to_string())?;
            conn.execute("DELETE FROM media_items WHERE id = ?1", params![id])
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    /// Removes `media_files` rows for files that were physically deleted, then
    /// prunes titles left with no files and no tracking. Titles that still carry
    /// tracking, watched episodes, resume progress or list membership are kept
    /// (with zero files); diary entries stay as detached snapshots when a title
    /// row is pruned.
    pub fn finish_delete_media_files(
        &self,
        media_ids: &[i64],
        deleted_paths: &[String],
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        for path in deleted_paths {
            conn.execute(
                "DELETE FROM media_files WHERE file_path = ?1",
                params![path],
            )
            .map_err(|e| e.to_string())?;
        }
        for &id in media_ids {
            let remaining: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM media_files WHERE media_item_id = ?1",
                    params![id],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            if remaining > 0 {
                continue;
            }
            let tracked: i64 = conn
                .query_row(
                    "SELECT EXISTS(
                        SELECT 1 FROM media_items mi
                        WHERE mi.id = ?1 AND (
                            mi.track_status != 'none'
                            OR mi.want_to_watch != 0
                            OR mi.planned_priority IS NOT NULL
                            OR mi.is_favorite != 0
                            OR mi.tier IS NOT NULL
                            OR EXISTS (SELECT 1 FROM watched_episodes we WHERE we.media_item_id = mi.id)
                            OR EXISTS (SELECT 1 FROM playback_progress pp WHERE pp.media_item_id = mi.id)
                            OR EXISTS (SELECT 1 FROM custom_list_items cli WHERE cli.media_item_id = mi.id)
                        )
                    )",
                    params![id],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            if tracked != 0 {
                continue;
            }
            conn.execute(
                "UPDATE torrent_matches SET media_item_id = NULL WHERE media_item_id = ?1",
                params![id],
            )
            .map_err(|e| e.to_string())?;
            conn.execute("DELETE FROM media_items WHERE id = ?1", params![id])
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn list_media(&self, query: &MediaQuery) -> Result<Vec<MediaItem>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, tmdb_id, media_type, title, original_title, year, overview,
                        director, genres_json, keywords_json, cast_json, rating, runtime,
                        poster_local_path, backdrop_local_path, watch_status, mood, mood_locked,
                        last_watched_at, added_at,
                        external_id, track_status, want_to_watch, planned_priority, is_favorite,
                        tier, total_seasons, total_episodes, last_watched_season, last_watched_episode,
                        completed_at, updated_at, sync_dirty, synced_at,
                        original_language, origin_country_json, imdb_id
                 FROM media_items",
            )
            .map_err(|e| e.to_string())?;

        let raw_items = stmt
            .query_map([], |row| {
                let genres_str: String = row.get(8)?;
                let keywords_str: String = row.get(9)?;
                let cast_str: String = row.get(10)?;
                let origin_country_str: Option<String> = row.get(35)?;
                Ok(MediaItem {
                    id: row.get(0)?,
                    tmdb_id: row.get(1)?,
                    imdb_id: row.get(36)?,
                    media_type: row.get(2)?,
                    title: row.get(3)?,
                    original_title: row.get(4)?,
                    year: row.get(5)?,
                    overview: row.get(6)?,
                    director: row.get(7)?,
                    genres: serde_json::from_str(&genres_str).unwrap_or_default(),
                    keywords: serde_json::from_str(&keywords_str).unwrap_or_default(),
                    cast_members: serde_json::from_str(&cast_str).unwrap_or_default(),
                    rating: row.get(11)?,
                    runtime: row.get(12)?,
                    poster_local_path: row.get(13)?,
                    backdrop_local_path: row.get(14)?,
                    watch_status: row.get(15)?,
                    external_id: row.get(20)?,
                    track_status: row.get(21)?,
                    want_to_watch: row.get::<_, i64>(22)? != 0,
                    planned_priority: row.get(23)?,
                    is_favorite: row.get::<_, i64>(24)? != 0,
                    tier: row.get(25)?,
                    total_seasons: row.get(26)?,
                    total_episodes_meta: row.get(27)?,
                    last_watched_season: row.get(28)?,
                    last_watched_episode: row.get(29)?,
                    completed_at: row.get(30)?,
                    updated_at: row.get(31)?,
                    sync_dirty: row.get::<_, i64>(32)? != 0,
                    synced_at: row.get(33)?,
                    mood: row.get(16)?,
                    mood_locked: row.get::<_, i64>(17)? != 0,
                    last_watched_at: row.get(18)?,
                    added_at: row.get(19)?,
                    resolution: None,
                    has_subtitles: false,
                    file_count: 0,
                    watched_episodes: 0,
                    total_episodes: 0,
                    next_episode_label: None,
                    next_episode_file_path: None,
                    next_episode_id: None,
                    primary_file_path: None,
                    original_language: row.get(34)?,
                    origin_country: origin_country_str
                        .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
                        .unwrap_or_default(),
                    paused: None,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut files_by_item: std::collections::HashMap<
            i64,
            Vec<(i64, String, Option<i32>, Option<i32>, Option<String>, bool, bool)>,
        > = std::collections::HashMap::new();
        {
            let mut fstmt = conn
                .prepare_cached(
                    "SELECT media_item_id, id, file_path, season, episode, resolution, has_subtitles, watched
                     FROM media_files
                     ORDER BY media_item_id ASC, COALESCE(season, 0) ASC, COALESCE(episode, 0) ASC, file_name ASC",
                )
                .map_err(|e| e.to_string())?;
            let frows = fstmt
                .query_map([], |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, Option<i32>>(3)?,
                        row.get::<_, Option<i32>>(4)?,
                        row.get::<_, Option<String>>(5)?,
                        row.get::<_, i64>(6)? != 0,
                        row.get::<_, i64>(7)? != 0,
                    ))
                })
                .map_err(|e| e.to_string())?;
            for r in frows {
                let (mid, fid, fpath, season, episode, res, subs, watched) =
                    r.map_err(|e| e.to_string())?;
                files_by_item.entry(mid).or_default().push((
                    fid,
                    fpath,
                    season,
                    episode,
                    res,
                    subs,
                    watched,
                ));
            }
        }

        let mut watched_by_item: std::collections::HashMap<i64, std::collections::HashSet<(i32, i32)>> =
            std::collections::HashMap::new();
        {
            let mut wstmt = conn
                .prepare_cached(
                    "SELECT media_item_id, season_number, episode_number FROM watched_episodes",
                )
                .map_err(|e| e.to_string())?;
            let wrows = wstmt
                .query_map([], |r| {
                    Ok((r.get::<_, i64>(0)?, r.get::<_, i32>(1)?, r.get::<_, i32>(2)?))
                })
                .map_err(|e| e.to_string())?;
            for r in wrows {
                if let Ok((mid, s, e)) = r {
                    watched_by_item.entry(mid).or_default().insert((s, e));
                }
            }
        }

        let empty_files: Vec<(i64, String, Option<i32>, Option<i32>, Option<String>, bool, bool)> =
            Vec::new();
        let empty_watched: std::collections::HashSet<(i32, i32)> = std::collections::HashSet::new();

        let mut items = Vec::new();
        for row in raw_items {
            let mut item = row.map_err(|e| e.to_string())?;
            let files = files_by_item.get(&item.id).unwrap_or(&empty_files);
            let watched_eps = watched_by_item.get(&item.id).unwrap_or(&empty_watched);
            Self::apply_file_stats(&mut item, files, watched_eps);
            items.push(item);
        }

        // Apply filters in Rust for clean flexibility with JSON arrays (genres, cast)
        let search_lc = query.search.as_ref().map(|s| s.trim().to_lowercase());
        items.retain(|item| {
            if let Some(mt) = &query.media_type {
                if !mt.is_empty() && mt != "all" && item.media_type != *mt {
                    return false;
                }
            }
            if let Some(ws) = &query.watch_status {
                if !ws.is_empty() && ws != "all" && item.watch_status != *ws {
                    return false;
                }
            }
            if let Some(lp) = &query.library_presence {
                match lp.as_str() {
                    "in_library" if item.file_count == 0 => return false,
                    "not_in_library" if item.file_count > 0 => return false,
                    "untracked"
                        if !is_derived_untracked(
                            item.file_count,
                            &item.track_status,
                            item.want_to_watch,
                            item.is_favorite,
                            item.tier.as_deref(),
                        ) =>
                    {
                        return false
                    }
                    _ => {}
                }
            }
            if let Some(ts) = &query.track_status {
                if !ts.is_empty() && ts != "all" {
                    if ts == "planned" {
                        if item.track_status != "planned" && !item.want_to_watch {
                            return false;
                        }
                    } else if item.track_status != *ts {
                        return false;
                    }
                }
            }
            if let Some(wtw) = query.want_to_watch {
                if item.want_to_watch != wtw {
                    return false;
                }
            }
            if let Some(pp) = &query.planned_priority {
                if !pp.is_empty() && pp != "all" {
                    let effective = item.planned_priority.as_deref().unwrap_or("normal");
                    if effective != pp.as_str() {
                        return false;
                    }
                }
            }
            if let Some(fav) = query.is_favorite {
                if item.is_favorite != fav {
                    return false;
                }
            }
            if let Some(t) = &query.tier {
                if !t.is_empty() && t != "all" {
                    if t == "unrated" {
                        if item.tier.is_some() {
                            return false;
                        }
                    } else if item.tier.as_deref() != Some(t.as_str()) {
                        return false;
                    }
                }
            }
            if let Some(m) = &query.mood {
                if !m.is_empty() && m != "all" && item.mood != *m {
                    return false;
                }
            }
            if let Some(y) = query.year {
                if item.year != Some(y) {
                    return false;
                }
            }
            if let Some(dec) = query.decade {
                match item.year {
                    Some(y) if y >= dec && y <= dec + 9 => {}
                    _ => return false,
                }
            }
            if let Some(dir) = &query.director {
                if !dir.is_empty() && dir != "all" {
                    let has_dir = item
                        .director
                        .as_deref()
                        .map(|d| d.split(',').any(|part| part.trim() == dir.as_str()))
                        .unwrap_or(false);
                    if !has_dir {
                        return false;
                    }
                }
            }
            if let Some(genre_filter) = &query.genre {
                if !genre_filter.is_empty()
                    && genre_filter != "all"
                    && !item.genres.iter().any(|g| g == genre_filter)
                {
                    return false;
                }
            }
            if let Some(genres_filter) = &query.genres {
                if !genres_filter.is_empty()
                    && !genres_filter
                        .iter()
                        .all(|gf| item.genres.iter().any(|ig| ig == gf))
                {
                    return false;
                }
            }
            if let Some(res) = &query.resolution {
                if !res.is_empty() && res != "all" && item.resolution.as_deref() != Some(res.as_str()) {
                    return false;
                }
            }
            if let Some(lang) = &query.language {
                if !lang.is_empty()
                    && lang != "all"
                    && item.original_language.as_deref() != Some(lang.as_str())
                {
                    return false;
                }
            }
            if let Some(country) = &query.country {
                if !country.is_empty()
                    && country != "all"
                    && !item.origin_country.iter().any(|c| c == country)
                {
                    return false;
                }
            }
            if let Some(fid) = query.folder_id {
                let has_folder: bool = conn
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM media_files WHERE media_item_id = ?1 AND folder_id = ?2)",
                        params![item.id, fid],
                        |r| r.get(0),
                    )
                    .unwrap_or(false);
                if !has_folder {
                    return false;
                }
            }
            if let Some(q) = &search_lc {
                if !q.is_empty() {
                    let in_title = item.title.to_lowercase().contains(q);
                    let in_dir = item
                        .director
                        .as_ref()
                        .map(|d| d.to_lowercase().contains(q))
                        .unwrap_or(false);
                    let in_cast = item
                        .cast_members
                        .iter()
                        .any(|c| c.to_lowercase().contains(q));
                    let in_genre = item.genres.iter().any(|g| g.to_lowercase().contains(q));
                    if !in_title && !in_dir && !in_cast && !in_genre {
                        return false;
                    }
                }
            }
            true
        });

        // Sort
        match query.sort_by.as_deref().unwrap_or("added_desc") {
            "year_desc" => items.sort_by(|a, b| b.year.unwrap_or(0).cmp(&a.year.unwrap_or(0))),
            "rating_desc" => items.sort_by(|a, b| {
                b.rating
                    .unwrap_or(0.0)
                    .partial_cmp(&a.rating.unwrap_or(0.0))
                    .unwrap_or(std::cmp::Ordering::Equal)
            }),
            "title_asc" => items.sort_by(|a, b| a.title.to_lowercase().cmp(&b.title.to_lowercase())),
            "last_watched_desc" => items.sort_by(|a, b| b.last_watched_at.cmp(&a.last_watched_at)),
            _ => items.sort_by(|a, b| b.added_at.cmp(&a.added_at)),
        }

        attach_paused(&conn, &mut items)?;
        Ok(items)
    }

    fn populate_file_stats(&self, conn: &Connection, item: &mut MediaItem) -> Result<(), String> {
        let mut stmt = conn
            .prepare_cached(
                "SELECT id, file_path, season, episode, resolution, has_subtitles, watched
                 FROM media_files
                 WHERE media_item_id = ?1
                 ORDER BY COALESCE(season, 0) ASC, COALESCE(episode, 0) ASC, file_name ASC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![item.id], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<i32>>(2)?,
                    row.get::<_, Option<i32>>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, i64>(5)? != 0,
                    row.get::<_, i64>(6)? != 0,
                ))
            })
            .map_err(|e| e.to_string())?;

        let mut files = Vec::new();
        for r in rows {
            files.push(r.map_err(|e| e.to_string())?);
        }

        let watched_ep_set: std::collections::HashSet<(i32, i32)> = if item.media_type == "tv" {
            let mut ep_stmt = conn
                .prepare_cached(
                    "SELECT season_number, episode_number FROM watched_episodes WHERE media_item_id = ?1",
                )
                .map_err(|e| e.to_string())?;
            let set = ep_stmt
                .query_map(params![item.id], |r| Ok((r.get::<_, i32>(0)?, r.get::<_, i32>(1)?)))
                .map_err(|e| e.to_string())?
                .filter_map(|r| r.ok())
                .collect();
            set
        } else {
            std::collections::HashSet::new()
        };

        Self::apply_file_stats(item, &files, &watched_ep_set);
        Ok(())
    }

    fn apply_file_stats(
        item: &mut MediaItem,
        files: &[(i64, String, Option<i32>, Option<i32>, Option<String>, bool, bool)],
        watched_ep_set: &std::collections::HashSet<(i32, i32)>,
    ) {
        let mut file_count = 0i64;
        let mut movie_watched = false;
        let mut any_subs = false;
        let mut best_res: Option<String> = None;
        let mut first_path: Option<String> = None;
        let mut next_ep: Option<(i64, String, String)> = None;

        for (fid, fpath, season, episode, res, subs, watched) in files {
            file_count += 1;
            if first_path.is_none() {
                first_path = Some(fpath.clone());
            }
            if *subs {
                any_subs = true;
            }
            if best_res.is_none() && res.is_some() {
                best_res = res.clone();
            }
            if item.media_type == "tv" {
                let is_ep_watched = match (season, episode) {
                    (Some(s), Some(e)) => watched_ep_set.contains(&(*s, *e)),
                    _ => *watched,
                };
                if !is_ep_watched && next_ep.is_none() {
                    let label = match (season, episode) {
                        (Some(s), Some(e)) => format!("S{:02}E{:02}", s, e),
                        (None, Some(e)) => format!("E{:02}", e),
                        _ => "Next Episode".to_string(),
                    };
                    next_ep = Some((*fid, label, fpath.clone()));
                }
            } else if *watched {
                movie_watched = true;
            }
        }

        item.file_count = file_count;
        item.total_episodes = if item.media_type == "tv" {
            item.total_episodes_meta
                .map(|n| n as i64)
                .filter(|&n| n > 0)
                .unwrap_or(file_count)
        } else {
            0
        };
        item.watched_episodes = if item.media_type == "tv" {
            watched_ep_set.len() as i64
        } else if movie_watched {
            1
        } else {
            0
        };
        item.has_subtitles = any_subs;
        item.resolution = best_res;
        item.primary_file_path = first_path;
        if let Some((nid, label, path)) = next_ep {
            item.next_episode_id = Some(nid);
            item.next_episode_label = Some(label);
            item.next_episode_file_path = Some(path);
        }
    }

    pub fn get_media_detail(&self, media_id: i64) -> Result<MediaDetail, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut item = conn
            .query_row(
                "SELECT id, tmdb_id, media_type, title, original_title, year, overview,
                        director, genres_json, keywords_json, cast_json, rating, runtime,
                        poster_local_path, backdrop_local_path, watch_status, mood, mood_locked,
                        last_watched_at, added_at,
                        external_id, track_status, want_to_watch, planned_priority, is_favorite,
                        tier, total_seasons, total_episodes, last_watched_season, last_watched_episode,
                        completed_at, updated_at, sync_dirty, synced_at,
                        original_language, origin_country_json, imdb_id
                 FROM media_items WHERE id = ?1",
                params![media_id],
                |row| {
                    let genres_str: String = row.get(8)?;
                    let keywords_str: String = row.get(9)?;
                    let cast_str: String = row.get(10)?;
                    let origin_country_str: Option<String> = row.get(35)?;
                    Ok(MediaItem {
                        id: row.get(0)?,
                        tmdb_id: row.get(1)?,
                        imdb_id: row.get(36)?,
                        media_type: row.get(2)?,
                        title: row.get(3)?,
                        original_title: row.get(4)?,
                        year: row.get(5)?,
                        overview: row.get(6)?,
                        director: row.get(7)?,
                        genres: serde_json::from_str(&genres_str).unwrap_or_default(),
                        keywords: serde_json::from_str(&keywords_str).unwrap_or_default(),
                        cast_members: serde_json::from_str(&cast_str).unwrap_or_default(),
                        rating: row.get(11)?,
                        runtime: row.get(12)?,
                        poster_local_path: row.get(13)?,
                        backdrop_local_path: row.get(14)?,
                        watch_status: row.get(15)?,
                        external_id: row.get(20)?,
                        track_status: row.get(21)?,
                        want_to_watch: row.get::<_, i64>(22)? != 0,
                        planned_priority: row.get(23)?,
                        is_favorite: row.get::<_, i64>(24)? != 0,
                        tier: row.get(25)?,
                        total_seasons: row.get(26)?,
                        total_episodes_meta: row.get(27)?,
                        last_watched_season: row.get(28)?,
                        last_watched_episode: row.get(29)?,
                        completed_at: row.get(30)?,
                        updated_at: row.get(31)?,
                        sync_dirty: row.get::<_, i64>(32)? != 0,
                        synced_at: row.get(33)?,
                        mood: row.get(16)?,
                        mood_locked: row.get::<_, i64>(17)? != 0,
                        last_watched_at: row.get(18)?,
                        added_at: row.get(19)?,
                        resolution: None,
                        has_subtitles: false,
                        file_count: 0,
                        watched_episodes: 0,
                        total_episodes: 0,
                        next_episode_label: None,
                        next_episode_file_path: None,
                        next_episode_id: None,
                        primary_file_path: None,
                        original_language: row.get(34)?,
                        origin_country: origin_country_str
                            .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
                            .unwrap_or_default(),
                        paused: None,
                    })
                },
            )
            .map_err(|e| e.to_string())?;

        self.populate_file_stats(&conn, &mut item)?;
        attach_paused(&conn, std::slice::from_mut(&mut item))?;

        let mut stmt = conn
            .prepare(
                "SELECT id, media_item_id, folder_id, file_path, file_name, file_size,
                        season, episode, episode_title, resolution, duration_secs, has_subtitles,
                        watched, last_watched_at, added_at
                 FROM media_files
                 WHERE media_item_id = ?1
                 ORDER BY COALESCE(season, 0) ASC, COALESCE(episode, 0) ASC, file_name ASC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![media_id], |row| {
                Ok(MediaFile {
                    id: row.get(0)?,
                    media_item_id: row.get(1)?,
                    folder_id: row.get(2)?,
                    file_path: row.get(3)?,
                    file_name: row.get(4)?,
                    file_size: row.get(5)?,
                    season: row.get(6)?,
                    episode: row.get(7)?,
                    episode_title: row.get(8)?,
                    resolution: row.get(9)?,
                    duration_secs: row.get(10)?,
                    has_subtitles: row.get::<_, i64>(11)? != 0,
                    watched: row.get::<_, i64>(12)? != 0,
                    last_watched_at: row.get(13)?,
                    added_at: row.get(14)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut files = Vec::new();
        for r in rows {
            files.push(r.map_err(|e| e.to_string())?);
        }

        Ok(MediaDetail { item, files })
    }

    pub fn get_filter_options(&self, media_type: Option<&str>) -> Result<FilterOptions, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut genres = BTreeSet::new();
        let mut directors = BTreeSet::new();
        let mut years = BTreeSet::new();
        let mut resolutions = BTreeSet::new();

        let filter_type = media_type.filter(|t| *t == "movie" || *t == "tv");

        let mut stmt = conn
            .prepare("SELECT media_type, genres_json, director, year FROM media_items")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<i32>>(3)?,
                ))
            })
            .map_err(|e| e.to_string())?;

        for r in rows {
            let (mt, g_json, dir, yr) = r.map_err(|e| e.to_string())?;
            if let Some(ft) = filter_type {
                if mt != ft {
                    continue;
                }
            }
            if let Ok(list) = serde_json::from_str::<Vec<String>>(&g_json) {
                for g in list {
                    genres.insert(g);
                }
            }
            if let Some(d) = dir {
                if !d.trim().is_empty() {
                    directors.insert(d);
                }
            }
            if let Some(y) = yr {
                years.insert(y);
            }
        }

        let mut r_stmt = conn
            .prepare(
                "SELECT DISTINCT mf.resolution
                 FROM media_files mf
                 JOIN media_items m ON m.id = mf.media_item_id
                 WHERE mf.resolution IS NOT NULL AND (?1 IS NULL OR m.media_type = ?1)",
            )
            .map_err(|e| e.to_string())?;
        let r_rows = r_stmt
            .query_map(params![filter_type], |row| row.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        for r in r_rows {
            resolutions.insert(r.map_err(|e| e.to_string())?);
        }

        Ok(FilterOptions {
            genres: genres.into_iter().collect(),
            directors: directors.into_iter().collect(),
            years: years.into_iter().rev().collect(),
            resolutions: resolutions.into_iter().collect(),
        })
    }

    pub fn set_watch_status(&self, media_id: i64, status: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let (prev_track_status, prev_completed_at): (String, Option<String>) = conn
            .query_row(
                "SELECT track_status, completed_at FROM media_items WHERE id = ?1",
                params![media_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap_or_else(|_| ("none".to_string(), None));
        let (next_track_status, next_want_to_watch) = legacy_status_to_tracker(status);
        let next_comp = next_completed_at(
            &prev_track_status,
            next_track_status,
            prev_completed_at.as_deref(),
            &now,
        );

        if status == "to_watch" || status == "untracked" {
            conn.execute(
                "UPDATE media_items
                 SET watch_status = ?1,
                     track_status = ?2,
                     want_to_watch = ?3,
                     completed_at = ?4,
                     updated_at = ?5,
                     sync_dirty = 1,
                     last_watched_at = NULL
                 WHERE id = ?6",
                params![
                    status,
                    next_track_status,
                    if next_want_to_watch { 1 } else { 0 },
                    next_comp,
                    now,
                    media_id
                ],
            )
            .map_err(|e| e.to_string())?;
        } else if status == "watching" || status == "watched" {
            conn.execute(
                "UPDATE media_items
                 SET watch_status = ?1,
                     track_status = ?2,
                     want_to_watch = ?3,
                     completed_at = ?4,
                     updated_at = ?5,
                     sync_dirty = 1,
                     last_watched_at = ?5
                 WHERE id = ?6",
                params![
                    status,
                    next_track_status,
                    if next_want_to_watch { 1 } else { 0 },
                    next_comp,
                    now,
                    media_id
                ],
            )
            .map_err(|e| e.to_string())?;
        } else {
            // For rewatch, preserve existing last_watched_at (do not fabricate a watch date)
            conn.execute(
                "UPDATE media_items
                 SET watch_status = ?1,
                     track_status = ?2,
                     want_to_watch = ?3,
                     completed_at = ?4,
                     updated_at = ?5,
                     sync_dirty = 1
                 WHERE id = ?6",
                params![
                    status,
                    next_track_status,
                    if next_want_to_watch { 1 } else { 0 },
                    next_comp,
                    now,
                    media_id
                ],
            )
            .map_err(|e| e.to_string())?;
        }

        if status == "watched" {
            conn.execute(
                "UPDATE media_files SET watched = 1 WHERE media_item_id = ?1",
                params![media_id],
            )
            .map_err(|e| e.to_string())?;
        } else if status == "to_watch" || status == "untracked" {
            conn.execute(
                "UPDATE media_files SET watched = 0, last_watched_at = NULL WHERE media_item_id = ?1",
                params![media_id],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn set_mood(&self, media_id: i64, mood: &str) -> Result<(), String> {
        let valid = matches!(
            mood,
            "uncategorized" | "light" | "heavy" | "intense" | "curious"
        );
        if !valid {
            return Err(format!("Invalid mood: {}", mood));
        }
        let locked: i64 = if mood == "uncategorized" { 0 } else { 1 };
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE media_items SET mood = ?1, mood_locked = ?2 WHERE id = ?3",
            params![mood, locked, media_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn auto_categorize_moods(&self) -> Result<AutoCategorizeResult, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, mood, genres_json, keywords_json
                 FROM media_items
                 WHERE mood_locked = 0",
            )
            .map_err(|e| e.to_string())?;

        let rows: Vec<(i64, String, String, String)> = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .map_err(|e| e.to_string())?
            .filter_map(|r| r.ok())
            .collect();
        drop(stmt);

        let mut categorized = 0usize;
        let mut remaining = 0usize;

        for (id, current_mood, genres_json, keywords_json) in rows {
            let genres: Vec<String> = serde_json::from_str(&genres_json).unwrap_or_default();
            let keywords: Vec<String> = serde_json::from_str(&keywords_json).unwrap_or_default();
            let next_mood = classify_mood(&genres, &keywords);
            if next_mood != "uncategorized" {
                if next_mood != current_mood {
                    conn.execute(
                        "UPDATE media_items SET mood = ?1 WHERE id = ?2",
                        params![next_mood, id],
                    )
                    .map_err(|e| e.to_string())?;
                    categorized += 1;
                }
            } else {
                remaining += 1;
            }
        }

        Ok(AutoCategorizeResult {
            categorized,
            remaining,
        })
    }

    pub fn apply_mood_updates(&self, updates: &[MoodUpdateItem]) -> Result<usize, String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut updated = 0usize;

        for u in updates {
            let valid = matches!(
                u.mood.as_str(),
                "uncategorized" | "light" | "heavy" | "intense" | "curious"
            );
            if !valid {
                continue;
            }
            let locked: i64 = if u.mood == "uncategorized" { 0 } else { 1 };
            tx.execute(
                "UPDATE media_items SET mood = ?1, mood_locked = ?2 WHERE id = ?3",
                params![u.mood, locked, u.media_id],
            )
            .map_err(|e| e.to_string())?;
            updated += 1;
        }

        tx.commit().map_err(|e| e.to_string())?;
        Ok(updated)
    }

    pub fn set_file_watched(&self, file_id: i64, watched: bool) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();

        let (media_item_id, season, episode, ep_title, dur_secs, media_type, prev_watched): (
            i64,
            Option<i32>,
            Option<i32>,
            Option<String>,
            Option<i64>,
            String,
            i64,
        ) = conn
            .query_row(
                "SELECT mf.media_item_id, mf.season, mf.episode, mf.episode_title, mf.duration_secs,
                        mi.media_type, mf.watched
                 FROM media_files mf
                 JOIN media_items mi ON mi.id = mf.media_item_id
                 WHERE mf.id = ?1",
                params![file_id],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                    ))
                },
            )
            .map_err(|e| e.to_string())?;

        conn.execute(
            "UPDATE media_files SET watched = ?1, last_watched_at = CASE WHEN ?1 = 1 THEN ?2 ELSE last_watched_at END WHERE id = ?3",
            params![if watched { 1 } else { 0 }, now, file_id],
        )
        .map_err(|e| e.to_string())?;

        let mut newly_watched = false;
        if media_type == "tv" {
            if let (Some(s), Some(e)) = (season, episode) {
                if watched {
                    let exists: bool = conn
                        .query_row(
                            "SELECT EXISTS(SELECT 1 FROM watched_episodes
                             WHERE media_item_id = ?1 AND season_number = ?2 AND episode_number = ?3)",
                            params![media_item_id, s, e],
                            |r| r.get(0),
                        )
                        .map_err(|e| e.to_string())?;
                    if !exists {
                        let runtime_min = dur_secs.filter(|&d| d > 0).map(|d| ((d as f64) / 60.0).round() as i32);
                        conn.execute(
                            "INSERT INTO watched_episodes (media_item_id, season_number, episode_number, episode_title, runtime, watched_at)
                             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                            params![media_item_id, s, e, ep_title, runtime_min, now],
                        )
                        .map_err(|e| e.to_string())?;
                        // Ticking this playable clears its own bookmark.
                        conn.execute(
                            "DELETE FROM playback_progress
                             WHERE media_item_id = ?1 AND season_number = ?2 AND episode_number = ?3",
                            params![media_item_id, s, e],
                        )
                        .map_err(|e| e.to_string())?;
                        newly_watched = true;
                    }
                } else {
                    conn.execute(
                        "DELETE FROM watched_episodes WHERE media_item_id = ?1 AND season_number = ?2 AND episode_number = ?3",
                        params![media_item_id, s, e],
                    )
                    .map_err(|e| e.to_string())?;
                }
            }
        } else if watched && prev_watched == 0 {
            newly_watched = true;
            // Movie files share the movie's (0, 0) bookmark.
            conn.execute(
                "DELETE FROM playback_progress
                 WHERE media_item_id = ?1 AND season_number = 0 AND episode_number = 0",
                params![media_item_id],
            )
            .map_err(|e| e.to_string())?;
        }

        if watched {
            // Recompute only when the playable was newly marked watched; a
            // rewatch changes no tracking.
            if newly_watched {
                self.recompute_media_watch_status(&conn, media_item_id, Some(&now))?;
            }
            Ok(())
        } else {
            self.recompute_media_watch_status(&conn, media_item_id, None)
        }
    }

    pub fn mark_file_played(&self, file_path: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let row: Option<(i64, i64)> = conn
            .query_row(
                "SELECT id, media_item_id FROM media_files WHERE file_path = ?1",
                params![file_path],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        if let Some((fid, mid)) = row {
            conn.execute(
                "UPDATE media_files SET last_watched_at = ?1 WHERE id = ?2",
                params![now, fid],
            )
            .map_err(|e| e.to_string())?;
            conn.execute(
                "UPDATE media_items SET watch_status = 'watching', last_watched_at = ?1 WHERE id = ?2",
                params![now, mid],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    fn recompute_media_watch_status(
        &self,
        conn: &Connection,
        media_item_id: i64,
        watched_at: Option<&str>,
    ) -> Result<(), String> {
        let (media_type, prev_track_status, prev_want_to_watch, total_eps_meta): (
            String,
            String,
            i64,
            Option<i32>,
        ) = conn
            .query_row(
                "SELECT media_type, track_status, want_to_watch, total_episodes
                 FROM media_items WHERE id = ?1",
                params![media_item_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .map_err(|e| e.to_string())?;

        // Never overwrite manual on_hold / dropped status during recompute
        if prev_track_status == "on_hold" || prev_track_status == "dropped" {
            return Ok(());
        }

        let (total, watched_count): (i64, i64) = if media_type == "tv" {
            let file_count: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM media_files WHERE media_item_id = ?1",
                    params![media_item_id],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            let watched_eps: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM watched_episodes WHERE media_item_id = ?1",
                    params![media_item_id],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            let effective_total = total_eps_meta
                .map(|n| n as i64)
                .filter(|&n| n > 0)
                .unwrap_or(file_count);
            (effective_total, watched_eps)
        } else {
            conn.query_row(
                "SELECT COUNT(*), COALESCE(SUM(watched), 0) FROM media_files WHERE media_item_id = ?1",
                params![media_item_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|e| e.to_string())?
        };

        let (next_track_status, next_want_to_watch): (&str, bool) = if watched_count == 0 {
            if prev_want_to_watch != 0 || prev_track_status == "planned" {
                ("planned", true)
            } else {
                ("none", false)
            }
        } else if total > 0 && watched_count >= total {
            ("completed", false)
        } else {
            ("in_progress", prev_want_to_watch != 0)
        };

        let now = Utc::now().to_rfc3339();
        let last_watched = if next_track_status == "none" || next_track_status == "planned" {
            LastWatchedRule::Clear
        } else {
            LastWatchedRule::SetOrKeep(watched_at)
        };
        apply_track_status(
            conn,
            media_item_id,
            &ApplyStatusOptions {
                status: next_track_status,
                source: TrackStatusSource::Recompute,
                want_to_watch: Some(next_want_to_watch),
                planned_priority: None,
                tier: None,
                episodes: &[],
                last_watched,
            },
            &now,
        )?;
        Ok(())
    }

    fn maybe_auto_notify_up_next(&self, conn: &Connection, media_id: i64) -> Result<(), String> {
        let enabled: bool = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'auto_notify_up_next'",
                [],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .map(|v| v == "true")
            .unwrap_or(false);
        if !enabled {
            return Ok(());
        }

        let row: Option<(Option<i64>, String, String, Option<i32>, Option<String>, String, Option<i32>, Option<String>, Option<String>)> = conn
            .query_row(
                "SELECT tmdb_id, media_type, title, year, director, genres_json, runtime, poster_local_path, overview
                 FROM media_items WHERE id = ?1",
                params![media_id],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                        r.get(7)?,
                        r.get(8)?,
                    ))
                },
            )
            .optional()
            .map_err(|e| e.to_string())?;

        if let Some((Some(tmdb_id), media_type, title, year, director, genres_json, runtime, poster_local_path, overview)) = row {
            let now = Utc::now().to_rfc3339();
            conn.execute(
                "INSERT INTO want_to_download
                    (tmdb_id, media_type, title, year, director, genres_json, runtime, poster_local_path, overview, added_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                 ON CONFLICT(tmdb_id, media_type) DO NOTHING",
                params![tmdb_id, media_type, title, year, director, genres_json, runtime, poster_local_path, overview, now],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn ensure_discover_media_item(
        &self,
        tmdb_id: i64,
        media_type: &str,
        title: &str,
        year: Option<i32>,
        overview: Option<&str>,
    ) -> Result<i64, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let existing: Option<i64> = conn
            .query_row(
                "SELECT id FROM media_items WHERE tmdb_id = ?1 AND media_type = ?2 LIMIT 1",
                params![tmdb_id, media_type],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if let Some(id) = existing {
            return Ok(id);
        }

        let now = Utc::now().to_rfc3339();
        let ext_id = tmdb_id.to_string();
        conn.execute(
            "INSERT INTO media_items (tmdb_id, external_id, media_type, title, year, overview, track_status, want_to_watch, added_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'none', 0, ?7, ?7)",
            params![tmdb_id, ext_id, media_type, title, year, overview, now],
        )
        .map_err(|e| e.to_string())?;
        Ok(conn.last_insert_rowid())
    }

    pub fn ensure_imported_media_item(
        &self,
        tmdb_id: Option<i64>,
        external_id: Option<&str>,
        media_type: &str,
        title: &str,
        year: Option<i32>,
        overview: Option<&str>,
    ) -> Result<i64, String> {
        if let Some(tid) = tmdb_id {
            return self.ensure_discover_media_item(tid, media_type, title, year, overview);
        }

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let trimmed_ext = external_id.map(str::trim).filter(|s| !s.is_empty());

        if let Some(ext) = trimmed_ext {
            let existing: Option<i64> = conn
                .query_row(
                    "SELECT id FROM media_items WHERE external_id = ?1 AND media_type = ?2 LIMIT 1",
                    params![ext, media_type],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if let Some(id) = existing {
                return Ok(id);
            }
        } else {
            let existing: Option<i64> = conn
                .query_row(
                    "SELECT id FROM media_items
                     WHERE LOWER(title) = LOWER(?1)
                       AND media_type = ?2
                       AND (?3 IS NULL OR year = ?3)
                     LIMIT 1",
                    params![title, media_type, year],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if let Some(id) = existing {
                return Ok(id);
            }
        }

        let now = Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO media_items (tmdb_id, external_id, media_type, title, year, overview, track_status, want_to_watch, added_at, updated_at)
             VALUES (NULL, ?1, ?2, ?3, ?4, ?5, 'none', 0, ?6, ?6)",
            params![trimmed_ext, media_type, title, year, overview, now],
        )
        .map_err(|e| e.to_string())?;
        Ok(conn.last_insert_rowid())
    }

    /// Explicit status change (status menu, bulk, command search, discover
    /// tracking). `episodes` is the show's TMDB episode list when the target
    /// status is Completed on TV; it is used to tick the missing episodes and
    /// is ignored for every other status.
    pub fn set_media_status(
        &self,
        media_id: i64,
        status: &str,
        want_to_watch_override: Option<bool>,
        planned_priority_override: Option<&str>,
        episodes: &[EpisodeSeed],
    ) -> Result<TrackStatusOutcome, String> {
        validate_track_status(status)?;
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let last_watched = match status {
            "in_progress" | "completed" => LastWatchedRule::Set(&now),
            "none" | "planned" => LastWatchedRule::Clear,
            _ => LastWatchedRule::Keep,
        };
        let (outcome, snapshot) = apply_track_status(
            &conn,
            media_id,
            &ApplyStatusOptions {
                status,
                source: TrackStatusSource::User,
                want_to_watch: want_to_watch_override,
                planned_priority: Some(planned_priority_override),
                tier: None,
                episodes,
                last_watched,
            },
            &now,
        )?;
        {
            let mut undo = self.manual_undo.lock().map_err(|e| e.to_string())?;
            undo.remove(&media_id);
            if outcome.can_undo {
                if let Some(snap) = snapshot {
                    undo.insert(media_id, snap);
                }
            }
        }
        let next_priority: Option<String> = conn
            .query_row(
                "SELECT planned_priority FROM media_items WHERE id = ?1",
                params![media_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .flatten();
        if next_priority.as_deref() == Some("up_next") {
            let _ = self.maybe_auto_notify_up_next(&conn, media_id);
        }
        Ok(outcome)
    }

    /// "Mark Completed" on the title page: the user-initiated Completed path,
    /// including TV backfill and Undo support.
    pub fn complete_title_manually(
        &self,
        media_id: i64,
        want_to_watch_override: Option<bool>,
        planned_priority_override: Option<&str>,
        episodes: &[EpisodeSeed],
    ) -> Result<TrackStatusOutcome, String> {
        self.set_media_status(
            media_id,
            "completed",
            want_to_watch_override,
            planned_priority_override,
            episodes,
        )
    }

    /// Undoes the most recent user-initiated Completed that ticked episodes:
    /// removes exactly the rows that call added and restores the previous
    /// title fields, file flags and cleared bookmarks.
    pub fn undo_manual_completion(&self, media_id: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let snapshot = {
            let mut undo = self.manual_undo.lock().map_err(|e| e.to_string())?;
            undo.remove(&media_id)
        };
        let Some(snapshot) = snapshot else {
            return Ok(());
        };
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        restore_manual_snapshot(&tx, media_id, &snapshot)?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Player completion (plan R5). Ticks the TV episode or movie file only if
    /// it was not watched before, recomputes only when something was newly
    /// marked, and always stamps `playback_progress` as finished at 0.
    #[allow(clippy::too_many_arguments)]
    pub fn complete_playable(
        &self,
        media_item_id: i64,
        season_number: i32,
        episode_number: i32,
        episode_title: Option<&str>,
        runtime: Option<i32>,
        file_id: Option<i64>,
        duration_ms: Option<i64>,
    ) -> Result<PlaybackCompletionOutcome, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let media_type: String = conn
            .query_row(
                "SELECT media_type FROM media_items WHERE id = ?1",
                params![media_item_id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;

        let mut newly_watched = false;
        let mut undo_record: Option<PlaybackUndoRecord> = None;

        if media_type == "tv" {
            let exists: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM watched_episodes
                     WHERE media_item_id = ?1 AND season_number = ?2 AND episode_number = ?3)",
                    params![media_item_id, season_number, episode_number],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            if !exists {
                conn.execute(
                    "INSERT INTO watched_episodes (media_item_id, season_number, episode_number, episode_title, runtime, watched_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![
                        media_item_id,
                        season_number,
                        episode_number,
                        episode_title,
                        runtime,
                        now
                    ],
                )
                .map_err(|e| e.to_string())?;
                conn.execute(
                    "UPDATE media_files SET watched = 1, last_watched_at = ?1
                     WHERE media_item_id = ?2 AND season = ?3 AND episode = ?4",
                    params![now, media_item_id, season_number, episode_number],
                )
                .map_err(|e| e.to_string())?;
                conn.execute(
                    "UPDATE media_items SET last_watched_season = ?1, last_watched_episode = ?2 WHERE id = ?3",
                    params![season_number, episode_number, media_item_id],
                )
                .map_err(|e| e.to_string())?;
                newly_watched = true;
                undo_record = Some(PlaybackUndoRecord::Episode);
            }
            mark_progress_finished(
                &conn,
                media_item_id,
                season_number,
                episode_number,
                duration_ms,
                &now,
            )?;
            if newly_watched {
                self.recompute_media_watch_status(&conn, media_item_id, Some(&now))?;
            }
        } else {
            // Movie: prefer the played file; fall back to the title's first
            // indexed file. When there is none, mark the title Watched directly.
            let target_file: Option<(i64, i64, Option<String>)> = if let Some(fid) = file_id {
                conn.query_row(
                    "SELECT id, watched, last_watched_at FROM media_files
                     WHERE id = ?1 AND media_item_id = ?2",
                    params![fid, media_item_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?
            } else {
                conn.query_row(
                    "SELECT id, watched, last_watched_at FROM media_files
                     WHERE media_item_id = ?1 ORDER BY id LIMIT 1",
                    params![media_item_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?
            };

            if let Some((fid, watched_before, last_watched_before)) = target_file {
                if watched_before == 0 {
                    conn.execute(
                        "UPDATE media_files SET watched = 1, last_watched_at = ?1 WHERE id = ?2",
                        params![now, fid],
                    )
                    .map_err(|e| e.to_string())?;
                    newly_watched = true;
                    undo_record = Some(PlaybackUndoRecord::File {
                        file_id: fid,
                        watched_before,
                        last_watched_before,
                    });
                }
                mark_progress_finished(&conn, media_item_id, 0, 0, duration_ms, &now)?;
                if newly_watched {
                    self.recompute_media_watch_status(&conn, media_item_id, Some(&now))?;
                }
            } else {
                let current_status: String = conn
                    .query_row(
                        "SELECT track_status FROM media_items WHERE id = ?1",
                        params![media_item_id],
                        |r| r.get(0),
                    )
                    .map_err(|e| e.to_string())?;
                if current_status != "completed" {
                    let (_, snapshot) = apply_track_status(
                        &conn,
                        media_item_id,
                        &ApplyStatusOptions {
                            status: "completed",
                            source: TrackStatusSource::User,
                            want_to_watch: Some(false),
                            planned_priority: Some(None),
                            tier: None,
                            episodes: &[],
                            last_watched: LastWatchedRule::Set(&now),
                        },
                        &now,
                    )?;
                    newly_watched = true;
                    undo_record = snapshot.map(|s| PlaybackUndoRecord::Title(Box::new(s)));
                }
                mark_progress_finished(&conn, media_item_id, 0, 0, duration_ms, &now)?;
            }
        }

        let key = if media_type == "tv" {
            (media_item_id, season_number, episode_number)
        } else {
            (media_item_id, 0, 0)
        };
        {
            let mut undo = self.playback_undo.lock().map_err(|e| e.to_string())?;
            undo.remove(&key);
            if newly_watched {
                if let Some(record) = undo_record {
                    undo.insert(key, record);
                }
            }
        }
        // TV: did this newly ticked episode finish the show? Total = TMDB
        // episode count when known, else the indexed file count (same rule as
        // `recompute_media_watch_status`). Rewatching an already ticked
        // episode never counts as finishing the series.
        let series_complete = if media_type == "tv" && newly_watched {
            let (total_eps_meta, file_count, watched_count): (Option<i32>, i64, i64) = conn
                .query_row(
                    "SELECT (SELECT total_episodes FROM media_items WHERE id = ?1),
                            (SELECT COUNT(*) FROM media_files WHERE media_item_id = ?1),
                            (SELECT COUNT(*) FROM watched_episodes WHERE media_item_id = ?1)",
                    params![media_item_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .map_err(|e| e.to_string())?;
            let total = total_eps_meta
                .filter(|&n| n > 0)
                .map(|n| n as i64)
                .unwrap_or(file_count);
            total > 0 && watched_count >= total
        } else {
            false
        };
        Ok(PlaybackCompletionOutcome {
            newly_watched,
            can_undo: newly_watched,
            media_type,
            series_complete,
        })
    }

    /// Undoes one playback completion that was newly watched: removes the
    /// tick / restores the file flag or completed title snapshot, recomputes
    /// when needed and turns the finished progress row back into a paused
    /// bookmark at `position_ms` (plan R5).
    pub fn undo_playback_completion(
        &self,
        media_item_id: i64,
        season_number: i32,
        episode_number: i32,
        position_ms: i64,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let key = (media_item_id, season_number, episode_number);
        let record = {
            let mut undo = self.playback_undo.lock().map_err(|e| e.to_string())?;
            undo.remove(&key)
        };
        let Some(record) = record else {
            return Ok(());
        };
        let needs_recompute = !matches!(&record, PlaybackUndoRecord::Title(_));
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        match &record {
            PlaybackUndoRecord::Episode => {
                tx.execute(
                    "DELETE FROM watched_episodes
                     WHERE media_item_id = ?1 AND season_number = ?2 AND episode_number = ?3",
                    params![media_item_id, season_number, episode_number],
                )
                .map_err(|e| e.to_string())?;
                tx.execute(
                    "UPDATE media_files SET watched = 0
                     WHERE media_item_id = ?1 AND season = ?2 AND episode = ?3",
                    params![media_item_id, season_number, episode_number],
                )
                .map_err(|e| e.to_string())?;
                restore_progress_unfinished(
                    &tx,
                    media_item_id,
                    season_number,
                    episode_number,
                    position_ms,
                    &now,
                )?;
            }
            PlaybackUndoRecord::File {
                file_id,
                watched_before,
                last_watched_before,
            } => {
                tx.execute(
                    "UPDATE media_files SET watched = ?1, last_watched_at = ?2
                     WHERE id = ?3 AND media_item_id = ?4",
                    params![watched_before, last_watched_before, file_id, media_item_id],
                )
                .map_err(|e| e.to_string())?;
                restore_progress_unfinished(&tx, media_item_id, 0, 0, position_ms, &now)?;
            }
            PlaybackUndoRecord::Title(snapshot) => {
                restore_manual_snapshot(&tx, media_item_id, snapshot)?;
                restore_progress_unfinished(&tx, media_item_id, 0, 0, position_ms, &now)?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        if needs_recompute {
            self.recompute_media_watch_status(&conn, media_item_id, None)?;
        }
        Ok(())
    }

    pub fn toggle_want_to_watch(
        &self,
        media_id: i64,
        planned_priority: Option<Option<&str>>,
    ) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let (prev_status, prev_want, prev_priority, prev_completed): (
            String,
            i64,
            Option<String>,
            Option<String>,
        ) = conn
            .query_row(
                "SELECT track_status, want_to_watch, planned_priority, completed_at
                 FROM media_items WHERE id = ?1",
                params![media_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .map_err(|e| e.to_string())?;

        let current_want = prev_want != 0 || prev_status == "planned";
        let next_want = match planned_priority {
            Some(None) => false,
            Some(Some(_)) => true,
            None => !current_want,
        };

        let next_status = if !next_want && (prev_status == "planned" || prev_status == "none") {
            "none".to_string()
        } else {
            prev_status.clone()
        };

        let next_priority: Option<String> = if next_want {
            match planned_priority {
                Some(Some(p)) if matches!(p, "up_next" | "high" | "normal") => Some(p.to_string()),
                _ => prev_priority,
            }
        } else {
            None
        };

        let legacy_status = tracker_to_legacy_status(&next_status, next_want);
        let next_comp =
            next_completed_at(&prev_status, &next_status, prev_completed.as_deref(), &now);

        conn.execute(
            "UPDATE media_items
             SET want_to_watch = ?1,
                 planned_priority = ?2,
                 track_status = ?3,
                 watch_status = ?4,
                 completed_at = ?5,
                 updated_at = ?6,
                 sync_dirty = 1
             WHERE id = ?7",
            params![
                if next_want { 1 } else { 0 },
                next_priority,
                next_status,
                legacy_status,
                next_comp,
                now,
                media_id
            ],
        )
        .map_err(|e| e.to_string())?;

        if next_want && next_priority.as_deref() == Some("up_next") {
            let _ = self.maybe_auto_notify_up_next(&conn, media_id);
        }
        Ok(next_want)
    }

    pub fn set_planned_priority(
        &self,
        media_id: i64,
        priority: Option<&str>,
    ) -> Result<(), String> {
        let valid = match priority {
            None => true,
            Some("up_next") | Some("high") | Some("normal") => true,
            _ => false,
        };
        if !valid {
            return Err("Invalid planned_priority".to_string());
        }

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let (prev_status, prev_want): (String, i64) = conn
            .query_row(
                "SELECT track_status, want_to_watch FROM media_items WHERE id = ?1",
                params![media_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|e| e.to_string())?;

        let next_want = priority.is_some() || prev_want != 0;
        let legacy_status = tracker_to_legacy_status(&prev_status, next_want);

        conn.execute(
            "UPDATE media_items
             SET planned_priority = ?1,
                 want_to_watch = ?2,
                 watch_status = ?3,
                 updated_at = ?4,
                 sync_dirty = 1
             WHERE id = ?5",
            params![
                priority,
                if next_want { 1 } else { 0 },
                legacy_status,
                now,
                media_id
            ],
        )
        .map_err(|e| e.to_string())?;

        if priority == Some("up_next") {
            let _ = self.maybe_auto_notify_up_next(&conn, media_id);
        }
        Ok(())
    }

    pub fn toggle_favorite(&self, media_id: i64) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let current: i64 = conn
            .query_row(
                "SELECT is_favorite FROM media_items WHERE id = ?1",
                params![media_id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        let next = current == 0;
        conn.execute(
            "UPDATE media_items SET is_favorite = ?1, updated_at = ?2, sync_dirty = 1 WHERE id = ?3",
            params![if next { 1 } else { 0 }, now, media_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(next)
    }

    pub fn get_track_status(&self, media_id: i64) -> Result<String, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT track_status FROM media_items WHERE id = ?1",
            params![media_id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())
    }

    /// Updates only the tier column, with no status side effects. Used when an
    /// explicit status was already applied in the same operation.
    pub fn set_media_tier_only(&self, media_id: i64, tier: Option<&str>) -> Result<(), String> {
        let norm_tier = normalize_tier(tier)?;
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "UPDATE media_items SET tier = ?1, updated_at = ?2, sync_dirty = 1 WHERE id = ?3",
            params![norm_tier, now, media_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Applies a tier. Assigning any tier implies Completed whenever the title
    /// is not already Completed: a TV show backfills its missing episodes from
    /// `episodes` (with Undo support), movie files become watched, and Planned
    /// state is cleared. Clearing a tier, or rating an already-Completed title,
    /// only changes the tier and never touches status, ticks or files.
    pub fn set_media_tier(
        &self,
        media_id: i64,
        tier: Option<&str>,
        episodes: &[EpisodeSeed],
    ) -> Result<TrackStatusOutcome, String> {
        let norm_tier = normalize_tier(tier)?;
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let prev_status: String = conn
            .query_row(
                "SELECT track_status FROM media_items WHERE id = ?1",
                params![media_id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if let (Some(tier_value), true) = (norm_tier, prev_status != "completed") {
            let (outcome, snapshot) = apply_track_status(
                &conn,
                media_id,
                &ApplyStatusOptions {
                    status: "completed",
                    source: TrackStatusSource::User,
                    want_to_watch: None,
                    planned_priority: Some(None),
                    tier: Some(tier_value),
                    episodes,
                    last_watched: LastWatchedRule::Set(&now),
                },
                &now,
            )?;
            {
                let mut undo = self.manual_undo.lock().map_err(|e| e.to_string())?;
                undo.remove(&media_id);
                if outcome.can_undo {
                    if let Some(snap) = snapshot {
                        undo.insert(media_id, snap);
                    }
                }
            }
            return Ok(outcome);
        }
        conn.execute(
            "UPDATE media_items SET tier = ?1, updated_at = ?2, sync_dirty = 1 WHERE id = ?3",
            params![norm_tier, now, media_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(TrackStatusOutcome {
            previous_status: prev_status.clone(),
            status: prev_status,
            added_episodes: Vec::new(),
            can_undo: false,
        })
    }

    // --- Playback progress: resume points (plan §1.8) ---

    /// Stored resume point for one playable plus the position the player should
    /// start at (`resume_position_ms`, already reduced to 0 when not resumable).
    pub fn get_playback_state(
        &self,
        media_item_id: i64,
        season_number: i32,
        episode_number: i32,
        duration_ms: Option<i64>,
    ) -> Result<PlaybackState, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let progress = conn
            .query_row(
                "SELECT media_item_id, season_number, episode_number, position_ms, duration_ms,
                        watch_seconds, finished_at, updated_at
                 FROM playback_progress
                 WHERE media_item_id = ?1 AND season_number = ?2 AND episode_number = ?3",
                params![media_item_id, season_number, episode_number],
                |r| {
                    Ok(PlaybackProgress {
                        media_item_id: r.get(0)?,
                        season_number: r.get(1)?,
                        episode_number: r.get(2)?,
                        position_ms: r.get(3)?,
                        duration_ms: r.get(4)?,
                        watch_seconds: r.get(5)?,
                        finished_at: r.get(6)?,
                        updated_at: r.get(7)?,
                    })
                },
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let resume_position_ms = resume_position(progress.as_ref(), duration_ms);
        Ok(PlaybackState {
            progress,
            resume_position_ms,
        })
    }

    /// Saves one heartbeat for a playable. Creates the row if needed, stores
    /// the new position, adds `watch_seconds` (played time since the previous
    /// save; 0 for pause/seek/close saves) to the row's total and clears
    /// `finished_at`, so the first heartbeat of a rewatch turns a finished row
    /// back into a paused bookmark (§1.7).
    pub fn save_playback_progress(
        &self,
        media_item_id: i64,
        season_number: i32,
        episode_number: i32,
        position_ms: i64,
        duration_ms: Option<i64>,
        watch_seconds: i64,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO playback_progress
                 (media_item_id, season_number, episode_number, position_ms, duration_ms,
                  watch_seconds, finished_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL, ?7)
             ON CONFLICT(media_item_id, season_number, episode_number) DO UPDATE SET
                 position_ms = excluded.position_ms,
                 duration_ms = COALESCE(excluded.duration_ms, playback_progress.duration_ms),
                 watch_seconds = playback_progress.watch_seconds + excluded.watch_seconds,
                 finished_at = NULL,
                 updated_at = excluded.updated_at",
            params![
                media_item_id,
                season_number,
                episode_number,
                position_ms.max(0),
                duration_ms.filter(|d| *d > 0),
                watch_seconds.max(0),
                now
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Removes the resume point and its watch-time row (X on a shelf card,
    /// "Start over" in the player). Ticks and status are not touched.
    pub fn clear_playback_state(
        &self,
        media_item_id: i64,
        season_number: i32,
        episode_number: i32,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM playback_progress
             WHERE media_item_id = ?1 AND season_number = ?2 AND episode_number = ?3",
            params![media_item_id, season_number, episode_number],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Stored subtitle delay for one playable in milliseconds (C4). 0 when
    /// nothing is stored. Clamped to ±`SUBTITLE_DELAY_MAX_MS`.
    pub fn get_subtitle_delay_ms(&self, file_key: &str) -> Result<i64, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let delay: Option<i64> = conn
            .query_row(
                "SELECT delay_ms FROM subtitle_prefs WHERE file_key = ?1",
                params![file_key],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        Ok(delay
            .unwrap_or(0)
            .clamp(-SUBTITLE_DELAY_MAX_MS, SUBTITLE_DELAY_MAX_MS))
    }

    /// Saves the subtitle delay of one playable (clamped to ±60 s). A reset to
    /// 0 keeps the row so the other per-playable preferences in it survive.
    pub fn set_subtitle_delay_ms(&self, file_key: &str, delay_ms: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let delay = delay_ms.clamp(-SUBTITLE_DELAY_MAX_MS, SUBTITLE_DELAY_MAX_MS);
        conn.execute(
            "INSERT INTO subtitle_prefs (file_key, delay_ms) VALUES (?1, ?2)
             ON CONFLICT(file_key) DO UPDATE SET delay_ms = excluded.delay_ms",
            params![file_key, delay],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Built-in player preferences (D4): volume, speed, fullscreen. Missing
    /// keys fall back to the defaults (80, 1.0, windowed).
    pub fn get_player_prefs(&self) -> Result<crate::models::PlayerPrefs, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let read = |key: &str| -> Result<Option<String>, String> {
            conn.query_row(
                "SELECT value FROM settings WHERE key = ?1",
                params![key],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())
        };
        let mut prefs = crate::models::PlayerPrefs::default();
        if let Some(value) = read("player_volume")?.and_then(|v| v.trim().parse::<u8>().ok()) {
            prefs.volume = value;
        }
        if let Some(value) = read("player_speed")?.and_then(|v| v.trim().parse::<f64>().ok()) {
            prefs.speed = value;
        }
        if let Some(value) = read("player_fullscreen")? {
            prefs.fullscreen = value.trim() == "true";
        }
        prefs.sanitize();
        Ok(prefs)
    }

    /// Saves the built-in player preferences, clamped to sane ranges.
    pub fn set_player_prefs(&self, prefs: &crate::models::PlayerPrefs) -> Result<(), String> {
        let mut clean = prefs.clone();
        clean.sanitize();
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        for (key, value) in [
            ("player_volume", clean.volume.to_string()),
            ("player_speed", format!("{:.2}", clean.speed)),
            (
                "player_fullscreen",
                if clean.fullscreen { "true" } else { "false" }.to_string(),
            ),
        ] {
            conn.execute(
                "INSERT INTO settings (key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![key, value],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    /// Last-used audio and subtitle track signatures of one playable (D4).
    /// Empty fields mean "never chosen" for that kind.
    pub fn get_track_prefs(&self, file_key: &str) -> Result<crate::models::TrackPrefs, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let row: Option<(Option<String>, Option<String>)> = conn
            .query_row(
                "SELECT sub_track, audio_track FROM subtitle_prefs WHERE file_key = ?1",
                params![file_key],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let clean = |value: Option<String>| {
            value
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty())
        };
        let (sub_track, audio_track) = match row {
            Some((sub, audio)) => (clean(sub), clean(audio)),
            None => (None, None),
        };
        Ok(crate::models::TrackPrefs {
            audio_track,
            sub_track,
        })
    }

    /// Remembers one track choice (`kind` = "audio" | "sub") for a playable
    /// (D4). The subtitle delay in the same row is preserved; a new row starts
    /// at delay 0.
    pub fn set_track_pref(
        &self,
        file_key: &str,
        kind: &str,
        value: Option<&str>,
    ) -> Result<(), String> {
        let column = match kind {
            "audio" => "audio_track",
            "sub" => "sub_track",
            _ => return Err(format!("Unknown track preference: {}", kind)),
        };
        let clean: Option<String> = value
            .map(|v| {
                v.chars()
                    .filter(|c| !c.is_control())
                    .take(200)
                    .collect::<String>()
                    .trim()
                    .to_string()
            })
            .filter(|v| !v.is_empty());
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let sql = format!(
            "INSERT INTO subtitle_prefs (file_key, delay_ms, {col}) VALUES (?1, 0, ?2)
             ON CONFLICT(file_key) DO UPDATE SET {col} = excluded.{col}",
            col = column
        );
        conn.execute(&sql, params![file_key, clean])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Records a video screenshot taken in the built-in player (D6).
    /// `media_item_id` is `None` for untracked files / streams. `source_path`
    /// and `playback` let the Screenshots tab reopen the video at the capture
    /// time (D8); both are optional for older captures.
    pub fn add_screenshot(
        &self,
        media_item_id: Option<i64>,
        file_path: &str,
        position_ms: i64,
        source_path: Option<&str>,
        playback: Option<&crate::models::PlaybackMeta>,
    ) -> Result<ScreenshotRecord, String> {
        let path = file_path.trim().to_string();
        if path.is_empty() {
            return Err("Screenshot path is empty.".to_string());
        }
        let source = source_path
            .map(str::trim)
            .filter(|p| !p.is_empty())
            .map(str::to_string);
        let season = playback.and_then(|m| m.season);
        let episode = playback.and_then(|m| m.episode);
        let file_id = playback.and_then(|m| m.file_id);
        let episode_title = playback.and_then(|m| m.episode_title.clone());
        let runtime = playback.and_then(|m| m.runtime);
        let created_at = Utc::now().to_rfc3339();
        let position_ms = position_ms.max(0);
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO screenshots
                (media_item_id, file_path, position_ms, created_at, source_path, season,
                 episode, file_id, episode_title, runtime)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                media_item_id,
                path,
                position_ms,
                created_at,
                source,
                season,
                episode,
                file_id,
                episode_title,
                runtime
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(ScreenshotRecord {
            id: conn.last_insert_rowid(),
            media_item_id,
            file_path: path,
            position_ms,
            created_at,
            source_path: source,
            season,
            episode,
            file_id,
            episode_title,
            runtime,
        })
    }

    /// Screenshots linked to one title (D6), newest first.
    pub fn list_screenshots(&self, media_item_id: i64) -> Result<Vec<ScreenshotRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, media_item_id, file_path, position_ms, created_at,
                        source_path, season, episode, file_id, episode_title, runtime
                 FROM screenshots WHERE media_item_id = ?1
                 ORDER BY created_at DESC, id DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![media_item_id], |r| {
                Ok(ScreenshotRecord {
                    id: r.get(0)?,
                    media_item_id: r.get(1)?,
                    file_path: r.get(2)?,
                    position_ms: r.get(3)?,
                    created_at: r.get(4)?,
                    source_path: r.get(5)?,
                    season: r.get(6)?,
                    episode: r.get(7)?,
                    file_id: r.get(8)?,
                    episode_title: r.get(9)?,
                    runtime: r.get(10)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    /// Title of one media item, used to find its `<Title> Screenshots` folder
    /// when a screenshot file was moved on disk (D8 follow-up).
    pub fn get_media_title(&self, media_id: i64) -> Result<Option<String>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT title FROM media_items WHERE id = ?1",
            params![media_id],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    /// Points a screenshot record at the file's new location after the user
    /// moved it on disk, so the title page keeps listing it (D8 follow-up).
    pub fn update_screenshot_path(&self, id: i64, file_path: &str) -> Result<(), String> {
        let path = file_path.trim();
        if path.is_empty() {
            return Err("Screenshot path is empty.".to_string());
        }
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE screenshots SET file_path = ?1 WHERE id = ?2",
            params![path, id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Specific screenshot rows by id (used when deleting selected captures).
    pub fn get_screenshots_by_ids(&self, ids: &[i64]) -> Result<Vec<ScreenshotRecord>, String> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, media_item_id, file_path, position_ms, created_at,
                        source_path, season, episode, file_id, episode_title, runtime
                 FROM screenshots WHERE id = ?1",
            )
            .map_err(|e| e.to_string())?;
        let mut rows = Vec::new();
        for id in ids {
            let found = stmt
                .query_row(params![id], |r| {
                    Ok(ScreenshotRecord {
                        id: r.get(0)?,
                        media_item_id: r.get(1)?,
                        file_path: r.get(2)?,
                        position_ms: r.get(3)?,
                        created_at: r.get(4)?,
                        source_path: r.get(5)?,
                        season: r.get(6)?,
                        episode: r.get(7)?,
                        file_id: r.get(8)?,
                        episode_title: r.get(9)?,
                        runtime: r.get(10)?,
                    })
                })
                .optional()
                .map_err(|e| e.to_string())?;
            if let Some(row) = found {
                rows.push(row);
            }
        }
        Ok(rows)
    }

    /// Removes screenshot rows by id; returns how many rows were deleted.
    pub fn delete_screenshot_rows(&self, ids: &[i64]) -> Result<usize, String> {
        if ids.is_empty() {
            return Ok(0);
        }
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut removed = 0usize;
        for id in ids {
            removed += tx
                .execute("DELETE FROM screenshots WHERE id = ?1", params![id])
                .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(removed)
    }

    /// Folder where screenshots are saved (D6). Empty = the default title
    /// folder beside the video (D8).
    pub fn get_screenshot_dir(&self) -> Result<String, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let stored: Option<String> = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'screenshot_dir'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        Ok(normalize_screenshot_dir(stored.as_deref().unwrap_or("")))
    }

    /// Saves the screenshot folder; blank resets it to the default title
    /// folder beside the video. Returns the stored (trimmed, control-stripped) value.
    pub fn set_screenshot_dir(&self, dir: &str) -> Result<String, String> {
        let clean = normalize_screenshot_dir(dir);
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('screenshot_dir', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![clean],
        )
        .map_err(|e| e.to_string())?;
        Ok(clean)
    }

    /// Last on-screen position of the mini player window (D7), in physical
    /// pixels. `None` until the mini player has been used and left once.
    pub fn get_mini_position(&self) -> Result<Option<(i32, i32)>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let stored: Option<String> = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'player_mini_pos'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some(raw) = stored else {
            return Ok(None);
        };
        let mut parts = raw.split(',');
        let parsed = parts
            .next()
            .and_then(|x| x.trim().parse::<i32>().ok())
            .zip(parts.next().and_then(|y| y.trim().parse::<i32>().ok()));
        Ok(parsed)
    }

    /// Remembers the mini player window position (D7). Out-of-range values are
    /// ignored rather than stored.
    pub fn set_mini_position(&self, x: i32, y: i32) -> Result<(), String> {
        if !(-100_000..=100_000).contains(&x) || !(-100_000..=100_000).contains(&y) {
            return Ok(());
        }
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('player_mini_pos', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![format!("{},{}", x, y)],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// X on a home-shelf card: clears only that playable's bookmark (the same
    /// as "Start over" in the player). Ticks and title status are untouched.
    pub fn dismiss_bookmark(
        &self,
        media_item_id: i64,
        season_number: i32,
        episode_number: i32,
    ) -> Result<(), String> {
        self.clear_playback_state(media_item_id, season_number, episode_number)
    }

    /// Resumable paused bookmarks of one title, newest activity first. Drives
    /// episode progress bars and play-button labels on the title page.
    pub fn list_title_bookmarks(
        &self,
        media_item_id: i64,
    ) -> Result<Vec<PlaybackProgress>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare_cached(
                "SELECT media_item_id, season_number, episode_number, position_ms, duration_ms,
                        watch_seconds, finished_at, updated_at
                 FROM playback_progress
                 WHERE media_item_id = ?1 AND finished_at IS NULL
                 ORDER BY updated_at DESC, rowid DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![media_item_id], |r| {
                Ok(PlaybackProgress {
                    media_item_id: r.get(0)?,
                    season_number: r.get(1)?,
                    episode_number: r.get(2)?,
                    position_ms: r.get(3)?,
                    duration_ms: r.get(4)?,
                    watch_seconds: r.get(5)?,
                    finished_at: r.get(6)?,
                    updated_at: r.get(7)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            let row = r.map_err(|e| e.to_string())?;
            if is_resumable_position(row.position_ms, row.duration_ms) {
                out.push(row);
            }
        }
        Ok(out)
    }

    /// Paused cards for the home shelf split into `(continue_watching,
    /// continue_rewatching)` by the title's current status: Completed titles
    /// go to Continue Rewatching, every other status to Continue Watching
    /// (plan 1.6). A status change therefore only moves a card between the
    /// two; it never hides or deletes it. Newest activity first, 12 per
    /// section. Rows that are finished or not resumable (< 15 s, inside the
    /// last minute) are not cards.
    pub fn list_home_shelf_paused(
        &self,
    ) -> Result<(Vec<ShelfCard>, Vec<ShelfCard>), String> {
        const SECTION_LIMIT: usize = 12;
        struct RawCard {
            card: ShelfCard,
            finished: Option<String>,
            completed: bool,
        }
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut watching: Vec<ShelfCard> = Vec::new();
        let mut rewatching: Vec<ShelfCard> = Vec::new();
        {
            let mut stmt = conn
                .prepare_cached(
                    "SELECT p.media_item_id, p.season_number, p.episode_number, p.position_ms,
                            p.duration_ms, p.finished_at, p.updated_at,
                            mi.media_type, mi.title, mi.year, mi.poster_local_path,
                            mi.backdrop_local_path, mi.track_status
                     FROM playback_progress p
                     JOIN media_items mi ON mi.id = p.media_item_id
                     ORDER BY p.updated_at DESC, p.rowid DESC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    Ok(RawCard {
                        card: ShelfCard {
                            media_item_id: r.get(0)?,
                            season_number: r.get(1)?,
                            episode_number: r.get(2)?,
                            position_ms: r.get(3)?,
                            duration_ms: r.get(4)?,
                            episode_title: None,
                            updated_at: r.get(6)?,
                            media_type: r.get(7)?,
                            title: r.get(8)?,
                            year: r.get(9)?,
                            poster_local_path: r.get(10)?,
                            backdrop_local_path: r.get(11)?,
                            file_id: None,
                            file_path: None,
                        },
                        finished: r.get(5)?,
                        completed: r.get::<_, String>(12)? == "completed",
                    })
                })
                .map_err(|e| e.to_string())?;
            for row in rows {
                let raw = row.map_err(|e| e.to_string())?;
                if raw.finished.is_some()
                    || !is_resumable_position(raw.card.position_ms, raw.card.duration_ms)
                {
                    continue;
                }
                let target = if raw.completed {
                    &mut rewatching
                } else {
                    &mut watching
                };
                if target.len() < SECTION_LIMIT {
                    target.push(raw.card);
                }
                if watching.len() >= SECTION_LIMIT && rewatching.len() >= SECTION_LIMIT {
                    break;
                }
            }
        }
        for cards in [&mut watching, &mut rewatching] {
            for card in cards.iter_mut() {
                let file: Option<(i64, String, Option<String>)> =
                    if card.media_type == "movie" {
                        conn.query_row(
                            "SELECT id, file_path, episode_title FROM media_files
                             WHERE media_item_id = ?1
                             ORDER BY id LIMIT 1",
                            params![card.media_item_id],
                            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                        )
                        .optional()
                        .map_err(|e| e.to_string())?
                    } else {
                        conn.query_row(
                            "SELECT id, file_path, episode_title FROM media_files
                             WHERE media_item_id = ?1 AND season = ?2 AND episode = ?3
                             ORDER BY id LIMIT 1",
                            params![
                                card.media_item_id,
                                card.season_number,
                                card.episode_number
                            ],
                            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                        )
                        .optional()
                        .map_err(|e| e.to_string())?
                    };
                if let Some((id, path, ep_title)) = file {
                    card.file_id = Some(id);
                    card.file_path = Some(path);
                    if card.media_type == "tv" {
                        card.episode_title = ep_title;
                    }
                }
            }
        }
        Ok((watching, rewatching))
    }

    /// Active TV shows that may get a Next Episode card (plan 1.4 / 1.6):
    /// status Active (`in_progress`), a TMDB id for the episode list, and no
    /// paused bookmark. Newest activity first.
    pub fn list_next_episode_shows(&self) -> Result<Vec<ShelfShow>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut paused_ids = std::collections::HashSet::new();
        {
            let mut pstmt = conn
                .prepare_cached(
                    "SELECT media_item_id, position_ms, duration_ms, finished_at
                     FROM playback_progress",
                )
                .map_err(|e| e.to_string())?;
            let rows = pstmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, i64>(1)?,
                        r.get::<_, Option<i64>>(2)?,
                        r.get::<_, Option<String>>(3)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            for r in rows {
                let (id, position_ms, duration_ms, finished_at) =
                    r.map_err(|e| e.to_string())?;
                if finished_at.is_none() && is_resumable_position(position_ms, duration_ms) {
                    paused_ids.insert(id);
                }
            }
        }
        let mut stmt = conn
            .prepare_cached(
                "SELECT id, tmdb_id, title, year, poster_local_path, backdrop_local_path,
                        COALESCE(last_watched_at, updated_at, '')
                 FROM media_items
                 WHERE media_type = 'tv' AND track_status = 'in_progress'
                   AND tmdb_id IS NOT NULL
                 ORDER BY COALESCE(last_watched_at, updated_at, '') DESC, id ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(ShelfShow {
                    media_item_id: r.get(0)?,
                    tmdb_id: r.get(1)?,
                    title: r.get(2)?,
                    year: r.get(3)?,
                    poster_local_path: r.get(4)?,
                    backdrop_local_path: r.get(5)?,
                    activity_at: r.get(6)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            let show = r.map_err(|e| e.to_string())?;
            if !paused_ids.contains(&show.media_item_id) {
                out.push(show);
            }
        }
        Ok(out)
    }

    /// Eligibility half of `get_show_next_episode` (plan 1.4 / B6): the same
    /// rules as the shelf's Next Episode section — Active TV show with a TMDB
    /// id and no paused bookmark. `None` for anything else (Completed, On
    /// Hold, Dropped, Planned/Untracked, movies, shows without TMDB id, shows
    /// with a resumable paused bookmark).
    pub fn next_episode_show(&self, media_item_id: i64) -> Result<Option<ShelfShow>, String> {
        Ok(self
            .list_next_episode_shows()?
            .into_iter()
            .find(|s| s.media_item_id == media_item_id))
    }

    /// Builds the Next Episode card for one show from its TMDB episode list
    /// (plan 1.4: anchor = latest ticked episode, next unticked after it, gap
    /// fallback, none when everything is ticked). The local file is attached
    /// when the episode is on disk.
    pub fn next_episode_for_show(
        &self,
        show: &ShelfShow,
        seeds: &[EpisodeSeed],
    ) -> Result<Option<NextEpisodeCard>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let watched: Vec<(i32, i32, String)> = {
            let mut stmt = conn
                .prepare_cached(
                    "SELECT season_number, episode_number, watched_at
                     FROM watched_episodes WHERE media_item_id = ?1",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![show.media_item_id], |r| {
                    Ok((r.get::<_, i32>(0)?, r.get::<_, i32>(1)?, r.get::<_, String>(2)?))
                })
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            for r in rows {
                out.push(r.map_err(|e| e.to_string())?);
            }
            out
        };
        let Some(next) = pick_next_episode(seeds, &watched) else {
            return Ok(None);
        };
        let file: Option<(i64, String)> = conn
            .query_row(
                "SELECT id, file_path FROM media_files
                 WHERE media_item_id = ?1 AND season = ?2 AND episode = ?3
                 ORDER BY id LIMIT 1",
                params![
                    show.media_item_id,
                    next.season_number,
                    next.episode_number
                ],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        Ok(Some(NextEpisodeCard {
            media_item_id: show.media_item_id,
            media_type: "tv".to_string(),
            title: show.title.clone(),
            year: show.year,
            poster_local_path: show.poster_local_path.clone(),
            backdrop_local_path: show.backdrop_local_path.clone(),
            season_number: next.season_number,
            episode_number: next.episode_number,
            episode_title: next.episode_title,
            runtime: next.runtime,
            file_id: file.as_ref().map(|(id, _)| *id),
            file_path: file.map(|(_, path)| path),
        }))
    }

    pub fn get_watched_episodes(&self, media_item_id: i64) -> Result<Vec<WatchedEpisode>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, media_item_id, season_number, episode_number, episode_title, runtime, watched_at
                 FROM watched_episodes
                 WHERE media_item_id = ?1
                 ORDER BY season_number ASC, episode_number ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![media_item_id], |r| {
                Ok(WatchedEpisode {
                    id: r.get(0)?,
                    media_item_id: r.get(1)?,
                    season_number: r.get(2)?,
                    episode_number: r.get(3)?,
                    episode_title: r.get(4)?,
                    runtime: r.get(5)?,
                    watched_at: r.get(6)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    /// Ticks one episode watched (plan B2). Idempotent: when the episode is
    /// already ticked nothing changes — in particular `watched_at` is not
    /// moved and no bookmark is touched — and `false` is returned. `true` means
    /// the episode was newly added; that also clears the episode's own
    /// bookmark (plan §1.2.1) and recomputes the show's status.
    pub fn mark_episode_watched(
        &self,
        media_item_id: i64,
        season_number: i32,
        episode_number: i32,
        episode_title: Option<&str>,
        runtime: Option<i32>,
    ) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM watched_episodes WHERE media_item_id = ?1 AND season_number = ?2 AND episode_number = ?3)",
                params![media_item_id, season_number, episode_number],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if exists {
            return Ok(false);
        }

        let now = Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO watched_episodes (media_item_id, season_number, episode_number, episode_title, runtime, watched_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![media_item_id, season_number, episode_number, episode_title, runtime, now],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE media_files SET watched = 1, last_watched_at = ?1
             WHERE media_item_id = ?2 AND season = ?3 AND episode = ?4",
            params![now, media_item_id, season_number, episode_number],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE media_items SET last_watched_season = ?1, last_watched_episode = ?2 WHERE id = ?3",
            params![season_number, episode_number, media_item_id],
        )
        .map_err(|e| e.to_string())?;
        // Ticking a playable clears its own bookmark (plan §1.2.1).
        conn.execute(
            "DELETE FROM playback_progress
             WHERE media_item_id = ?1 AND season_number = ?2 AND episode_number = ?3",
            params![media_item_id, season_number, episode_number],
        )
        .map_err(|e| e.to_string())?;

        self.recompute_media_watch_status(&conn, media_item_id, Some(&now))?;
        Ok(true)
    }

    /// Removes the watched tick of one episode (idempotent). Bookmarks are left
    /// alone; the show's status is recomputed without a new `watched_at`.
    pub fn unmark_episode_watched(
        &self,
        media_item_id: i64,
        season_number: i32,
        episode_number: i32,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM watched_episodes WHERE media_item_id = ?1 AND season_number = ?2 AND episode_number = ?3",
            params![media_item_id, season_number, episode_number],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE media_files SET watched = 0
             WHERE media_item_id = ?1 AND season = ?2 AND episode = ?3",
            params![media_item_id, season_number, episode_number],
        )
        .map_err(|e| e.to_string())?;
        self.recompute_media_watch_status(&conn, media_item_id, None)?;
        Ok(())
    }

    pub fn mark_season_watched(
        &self,
        media_item_id: i64,
        season_number: i32,
        episodes: &[EpisodeRefInput],
        watched: bool,
    ) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let tx = conn.transaction().map_err(|e| e.to_string())?;

        let mut inserted_any = false;
        if watched {
            let mut max_ep = 0i32;
            for ep in episodes {
                if ep.episode_number > max_ep {
                    max_ep = ep.episode_number;
                }
                let exists: bool = tx
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM watched_episodes
                         WHERE media_item_id = ?1 AND season_number = ?2 AND episode_number = ?3)",
                        params![media_item_id, season_number, ep.episode_number],
                        |r| r.get(0),
                    )
                    .map_err(|e| e.to_string())?;
                if !exists {
                    tx.execute(
                        "INSERT INTO watched_episodes (media_item_id, season_number, episode_number, episode_title, runtime, watched_at)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                        params![
                            media_item_id,
                            season_number,
                            ep.episode_number,
                            ep.episode_title,
                            ep.runtime,
                            now
                        ],
                    )
                    .map_err(|e| e.to_string())?;
                    // Each newly ticked playable clears its own bookmark;
                    // bookmarks on already-ticked episodes are left alone.
                    tx.execute(
                        "DELETE FROM playback_progress
                         WHERE media_item_id = ?1 AND season_number = ?2 AND episode_number = ?3",
                        params![media_item_id, season_number, ep.episode_number],
                    )
                    .map_err(|e| e.to_string())?;
                    inserted_any = true;
                }
                tx.execute(
                    "UPDATE media_files SET watched = 1, last_watched_at = ?1
                     WHERE media_item_id = ?2 AND season = ?3 AND episode = ?4",
                    params![now, media_item_id, season_number, ep.episode_number],
                )
                .map_err(|e| e.to_string())?;
            }
            if max_ep > 0 {
                tx.execute(
                    "UPDATE media_items SET last_watched_season = ?1, last_watched_episode = ?2 WHERE id = ?3",
                    params![season_number, max_ep, media_item_id],
                )
                .map_err(|e| e.to_string())?;
            }
        } else {
            tx.execute(
                "DELETE FROM watched_episodes WHERE media_item_id = ?1 AND season_number = ?2",
                params![media_item_id, season_number],
            )
            .map_err(|e| e.to_string())?;
            tx.execute(
                "UPDATE media_files SET watched = 0 WHERE media_item_id = ?1 AND season = ?2",
                params![media_item_id, season_number],
            )
            .map_err(|e| e.to_string())?;
        }

        tx.commit().map_err(|e| e.to_string())?;
        if watched {
            if inserted_any {
                self.recompute_media_watch_status(&conn, media_item_id, Some(&now))?;
            }
            Ok(())
        } else {
            self.recompute_media_watch_status(&conn, media_item_id, None)
        }
    }

    pub fn clear_media_tracking(&self, media_id: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "UPDATE media_items
             SET track_status = 'none',
                 watch_status = 'untracked',
                 want_to_watch = 0,
                 planned_priority = NULL,
                 is_favorite = 0,
                 tier = NULL,
                 last_watched_season = NULL,
                 last_watched_episode = NULL,
                 completed_at = NULL,
                 last_watched_at = NULL,
                 updated_at = ?1,
                 sync_dirty = 1
             WHERE id = ?2",
            params![now, media_id],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM watched_episodes WHERE media_item_id = ?1",
            params![media_id],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE media_files SET watched = 0, last_watched_at = NULL WHERE media_item_id = ?1",
            params![media_id],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM playback_progress WHERE media_item_id = ?1",
            params![media_id],
        )
        .map_err(|e| e.to_string())?;
        prune_untracked_orphans(&conn)?;
        Ok(())
    }

    pub fn unlink_media_file(&self, file_id: i64) -> Result<i64, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let (file_name, media_type): (String, String) = conn
            .query_row(
                "SELECT mf.file_name, mi.media_type
                 FROM media_files mf
                 JOIN media_items mi ON mi.id = mf.media_item_id
                 WHERE mf.id = ?1",
                params![file_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let clean_title = std::path::Path::new(&file_name)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(&file_name)
            .to_string();
        conn.execute(
            "INSERT INTO media_items (media_type, title, track_status, watch_status, want_to_watch, added_at, updated_at, auto_match_disabled)
             VALUES (?1, ?2, 'none', 'untracked', 0, ?3, ?3, 1)",
            params![media_type, clean_title, now],
        )
        .map_err(|e| e.to_string())?;
        let new_item_id = conn.last_insert_rowid();
        conn.execute(
            "UPDATE media_files SET media_item_id = ?1 WHERE id = ?2",
            params![new_item_id, file_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(new_item_id)
    }

    pub fn ignore_media_file(&self, file_id: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let (file_path, title): (String, Option<String>) = conn
            .query_row(
                "SELECT mf.file_path, mi.title
                 FROM media_files mf
                 LEFT JOIN media_items mi ON mi.id = mf.media_item_id
                 WHERE mf.id = ?1",
                params![file_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "INSERT OR IGNORE INTO ignored_paths (file_path, created_at, title) VALUES (?1, ?2, ?3)",
            params![file_path, now, title],
        )
        .map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM media_files WHERE id = ?1", params![file_id])
            .map_err(|e| e.to_string())?;
        prune_untracked_orphans(&conn)?;
        Ok(())
    }

    pub fn check_rewatch_status(&self, media_item_id: i64) -> Result<RewatchInfo, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let previous_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM entries
                 WHERE media_item_id = ?1 AND status IS NOT NULL AND status != ''",
                params![media_item_id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        let is_completed: bool = conn
            .query_row(
                "SELECT track_status = 'completed' FROM media_items WHERE id = ?1",
                params![media_item_id],
                |r| r.get(0),
            )
            .unwrap_or(false);
        let is_rewatch = previous_count > 0 || is_completed;
        Ok(RewatchInfo {
            is_rewatch,
            previous_count,
            suggested_watch_number: previous_count + 1,
        })
    }

    /// Saves a diary entry and applies its status to the title through the
    /// shared status helper. `episodes` is the show's TMDB episode list (used
    /// only when the entry completes a TV show). An entry with no status (or
    /// status `none`) leaves status, ticks, files and bookmarks untouched.
    pub fn save_entry(
        &self,
        input: &SaveEntryInput,
        episodes: &[EpisodeSeed],
    ) -> Result<SaveEntryResult, String> {
        if let Some(ref b) = input.body {
            if b.len() > 20_000 {
                return Err("Entry body too long (max 20,000 chars).".to_string());
            }
        }
        let now = Utc::now().to_rfc3339();
        let logged_date = input
            .logged_date
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let date_precision = logged_date.map(|d| {
            input
                .date_precision
                .as_deref()
                .filter(|p| matches!(*p, "day" | "month" | "year"))
                .unwrap_or(if d.len() == 4 {
                    "year"
                } else if d.len() == 7 {
                    "month"
                } else {
                    "day"
                })
        });
        let status = input
            .status
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let tier = input
            .tier
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let body = input
            .body
            .as_deref()
            .map(|s| s.to_string())
            .filter(|s| !s.trim().is_empty());
        let is_rewatch = input.is_rewatch.unwrap_or(false);
        let is_review = input.is_review.unwrap_or(false);
        let has_spoilers = input.has_spoilers.unwrap_or(false);

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        // Snapshot of the title for this entry; None when the title has been
        // removed from the library (editing a detached entry still works).
        let media_snapshot: Option<(String, String, Option<i32>, Option<String>, Option<i32>)> = conn
            .query_row(
                "SELECT title, media_type, year, poster_local_path, runtime
                 FROM media_items WHERE id = ?1",
                params![input.media_item_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let entry_id = if let Some(eid) = input.entry_id {
            conn.execute(
                "UPDATE entries
                 SET status = ?1,
                     logged_date = ?2,
                     date_precision = ?3,
                     is_rewatch = ?4,
                     tier = ?5,
                     body = ?6,
                     is_review = ?7,
                     has_spoilers = ?8,
                     updated_at = ?9,
                     sync_dirty = 1
                 WHERE id = ?10",
                params![
                    status,
                    logged_date,
                    date_precision,
                    if is_rewatch { 1 } else { 0 },
                    tier,
                    body,
                    if is_review { 1 } else { 0 },
                    if has_spoilers { 1 } else { 0 },
                    now,
                    eid
                ],
            )
            .map_err(|e| e.to_string())?;
            eid
        } else {
            let snapshot = media_snapshot
                .as_ref()
                .ok_or_else(|| "Title not found".to_string())?;
            conn.execute(
                "INSERT INTO entries
                    (media_item_id, status, logged_date, date_precision, is_rewatch, tier, body,
                     is_review, has_spoilers, created_at, updated_at, sync_dirty,
                     snapshot_title, snapshot_media_type, snapshot_year,
                     snapshot_poster_local_path, snapshot_runtime)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10, 1, ?11, ?12, ?13, ?14, ?15)",
                params![
                    input.media_item_id,
                    status,
                    logged_date,
                    date_precision,
                    if is_rewatch { 1 } else { 0 },
                    tier,
                    body,
                    if is_review { 1 } else { 0 },
                    if has_spoilers { 1 } else { 0 },
                    now,
                    snapshot.0,
                    snapshot.1,
                    snapshot.2,
                    snapshot.3,
                    snapshot.4
                ],
            )
            .map_err(|e| e.to_string())?;
            conn.last_insert_rowid()
        };

        // Sync entry → media_items (Musubi rule: rating with no status implies completed)
        // Sync entry -> media_items (Musubi rule: a rating/tier with no status
        // implies Completed for any title not already Completed; an explicit
        // status in the same entry always wins). Every change of status goes
        // through the shared helper; a plain log (no status and no tier)
        // changes nothing about the title's status, ticks, files or bookmarks.
        // Detached entries (title removed from the library) skip this sync.
        let prev: Option<(String, i64)> = conn
            .query_row(
                "SELECT track_status, want_to_watch FROM media_items WHERE id = ?1",
                params![input.media_item_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        let outcome = if let Some((prev_status, prev_want)) = prev {
            let requested_status = status.filter(|s| *s != "none");
            let implies_completed =
                requested_status.is_none() && tier.is_some() && prev_status != "completed";
            let target_status = requested_status.or(if implies_completed {
                Some("completed")
            } else {
                None
            });

            if let Some(target_status) = target_status {
                let next_want = if target_status == "completed" {
                    false
                } else {
                    prev_want != 0
                };
                let last_watched = match target_status {
                    "in_progress" | "completed" => LastWatchedRule::Set(&now),
                    "none" | "planned" => LastWatchedRule::Clear,
                    _ => LastWatchedRule::Keep,
                };
                let (outcome, snapshot) = apply_track_status(
                    &conn,
                    input.media_item_id,
                    &ApplyStatusOptions {
                        status: target_status,
                        source: TrackStatusSource::User,
                        want_to_watch: Some(next_want),
                        planned_priority: None,
                        tier,
                        episodes: if target_status == "completed" { episodes } else { &[] },
                        last_watched,
                    },
                    &now,
                )?;
                {
                    let mut undo = self.manual_undo.lock().map_err(|e| e.to_string())?;
                    undo.remove(&input.media_item_id);
                    if outcome.can_undo {
                        if let Some(snap) = snapshot {
                            undo.insert(input.media_item_id, snap);
                        }
                    }
                }
                outcome
            } else {
                if tier.is_some() {
                    conn.execute(
                        "UPDATE media_items
                         SET tier = COALESCE(?1, tier), updated_at = ?2, sync_dirty = 1
                         WHERE id = ?3",
                        params![tier, now, input.media_item_id],
                    )
                    .map_err(|e| e.to_string())?;
                }
                TrackStatusOutcome {
                    previous_status: prev_status.clone(),
                    status: prev_status,
                    added_episodes: Vec::new(),
                    can_undo: false,
                }
            }
        } else {
            TrackStatusOutcome {
                previous_status: "none".to_string(),
                status: "none".to_string(),
                added_episodes: Vec::new(),
                can_undo: false,
            }
        };

        Ok(SaveEntryResult { entry_id, outcome })
    }

    pub fn delete_entry(&self, entry_id: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        // Deleting an entry never deletes the title or alters its current status/tier (Musubi rule)
        conn.execute("DELETE FROM entries WHERE id = ?1", params![entry_id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_entries_for_media(&self, media_item_id: i64) -> Result<Vec<Entry>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, media_item_id, status, logged_date, date_precision, is_rewatch,
                        tier, body, is_review, has_spoilers, created_at, updated_at, sync_dirty
                 FROM entries
                 WHERE media_item_id = ?1
                 ORDER BY COALESCE(logged_date, created_at) DESC, created_at DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![media_item_id], |r| {
                let body: Option<String> = r.get(7)?;
                let tier: Option<String> = r.get(6)?;
                let is_review = r.get::<_, i64>(8)? != 0;
                let entry_kind =
                    derive_entry_kind(body.as_deref(), tier.as_deref(), is_review).to_string();
                Ok(Entry {
                    id: r.get(0)?,
                    media_item_id: r.get(1)?,
                    status: r.get(2)?,
                    logged_date: r.get(3)?,
                    date_precision: r.get(4)?,
                    is_rewatch: r.get::<_, i64>(5)? != 0,
                    tier,
                    body,
                    is_review,
                    has_spoilers: r.get::<_, i64>(9)? != 0,
                    entry_kind,
                    created_at: r.get(10)?,
                    updated_at: r.get(11)?,
                    sync_dirty: r.get::<_, i64>(12)? != 0,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn get_unified_diary(&self, query: &DiaryQuery) -> Result<DiaryResponse, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT e.id, e.media_item_id,
                        COALESCE(mi.media_type, e.snapshot_media_type, 'movie'),
                        COALESCE(mi.title, e.snapshot_title, 'Unknown'),
                        COALESCE(mi.year, e.snapshot_year),
                        COALESCE(mi.poster_local_path, e.snapshot_poster_local_path),
                        e.status, e.logged_date, e.date_precision, e.is_rewatch,
                        e.tier, e.body, e.is_review, e.has_spoilers, e.created_at, e.updated_at,
                        CASE WHEN mi.id IS NULL THEN 0 ELSE 1 END
                 FROM entries e
                 LEFT JOIN media_items mi ON mi.id = e.media_item_id
                 WHERE e.status IS NOT NULL AND e.status != ''
                   AND e.logged_date IS NOT NULL AND e.logged_date != ''
                 ORDER BY e.logged_date DESC, e.created_at DESC
                 LIMIT 500",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let body: Option<String> = r.get(11)?;
                let tier: Option<String> = r.get(10)?;
                let is_review = r.get::<_, i64>(12)? != 0;
                let entry_kind =
                    derive_entry_kind(body.as_deref(), tier.as_deref(), is_review).to_string();
                Ok(DiaryEntryItem {
                    id: r.get(0)?,
                    media_item_id: r.get(1)?,
                    media_exists: r.get::<_, i64>(16)? != 0,
                    media_type: r.get(2)?,
                    title: r.get(3)?,
                    year: r.get(4)?,
                    poster_local_path: r.get(5)?,
                    status: r.get(6)?,
                    logged_date: r.get(7)?,
                    date_precision: r.get(8)?,
                    is_rewatch: r.get::<_, i64>(9)? != 0,
                    tier,
                    body,
                    is_review,
                    has_spoilers: r.get::<_, i64>(13)? != 0,
                    entry_kind,
                    created_at: r.get(14)?,
                    updated_at: r.get(15)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut all_items = Vec::new();
        for r in rows {
            all_items.push(r.map_err(|e| e.to_string())?);
        }

        let mut years_set = BTreeSet::<i32>::new();
        let mut months_map = std::collections::BTreeMap::<String, usize>::new();
        let mut total_logs = 0usize;
        let mut total_reviews = 0usize;
        let mut total_rewatches = 0usize;

        for item in &all_items {
            if let Some(ref d) = item.logged_date {
                if d.len() >= 4 {
                    if let Ok(y) = d[0..4].parse::<i32>() {
                        years_set.insert(y);
                    }
                }
                if d.len() >= 7 {
                    let ym = d[0..7].to_string();
                    *months_map.entry(ym).or_insert(0) += 1;
                }
            }
            if item.entry_kind == "log" {
                total_logs += 1;
            } else {
                total_reviews += 1;
            }
            if item.is_rewatch {
                total_rewatches += 1;
            }
        }

        let available_years: Vec<i32> = years_set.into_iter().rev().collect();
        let available_months: Vec<DiaryMonthOption> = months_map
            .into_iter()
            .rev()
            .map(|(key, count)| DiaryMonthOption {
                label: format_month_label(&key),
                key,
                count,
            })
            .collect();

        let search_lc = query.search.as_ref().map(|s| s.trim().to_lowercase());
        let items: Vec<DiaryEntryItem> = all_items
            .into_iter()
            .filter(|e| {
                if let Some(ref mt) = query.media_type {
                    if !mt.is_empty() && mt != "all" && e.media_type != *mt {
                        return false;
                    }
                }
                if let Some(ref et) = query.entry_type {
                    match et.as_str() {
                        "logs_only" if e.entry_kind != "log" => return false,
                        "reviews_only" if e.entry_kind == "log" => return false,
                        _ => {}
                    }
                }
                if let Some(ref t) = query.tier {
                    if !t.is_empty() && t != "all" {
                        if t == "unrated" {
                            if e.tier.is_some() {
                                return false;
                            }
                        } else if e.tier.as_deref() != Some(t.as_str()) {
                            return false;
                        }
                    }
                }
                if let Some(ref m) = query.month {
                    if !m.is_empty() && m != "all" {
                        if !e
                            .logged_date
                            .as_deref()
                            .map(|d| d.starts_with(m.as_str()))
                            .unwrap_or(false)
                        {
                            return false;
                        }
                    }
                } else if let Some(y) = query.year {
                    let prefix = y.to_string();
                    if !e
                        .logged_date
                        .as_deref()
                        .map(|d| d.starts_with(&prefix))
                        .unwrap_or(false)
                    {
                        return false;
                    }
                }
                if query.rewatches_only == Some(true) && !e.is_rewatch {
                    return false;
                }
                if let Some(ref q) = search_lc {
                    if !q.is_empty() {
                        let in_title = e.title.to_lowercase().contains(q);
                        let in_body = e
                            .body
                            .as_deref()
                            .map(|b| b.to_lowercase().contains(q))
                            .unwrap_or(false);
                        if !in_title && !in_body {
                            return false;
                        }
                    }
                }
                true
            })
            .collect();

        Ok(DiaryResponse {
            items,
            available_years,
            available_months,
            total_logs,
            total_reviews,
            total_rewatches,
        })
    }

    pub fn list_all_entries(&self, query: &EntriesQuery) -> Result<Vec<DiaryEntryItem>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let order_sql = if query.sort_by.as_deref() == Some("oldest") {
            "ORDER BY COALESCE(NULLIF(e.logged_date, ''), substr(e.created_at, 1, 10)) ASC, e.created_at ASC, e.id ASC"
        } else {
            "ORDER BY COALESCE(NULLIF(e.logged_date, ''), substr(e.created_at, 1, 10)) DESC, e.created_at DESC, e.id DESC"
        };
        let sql = format!(
            "SELECT e.id, e.media_item_id,
                    COALESCE(mi.media_type, e.snapshot_media_type, 'movie'),
                    COALESCE(mi.title, e.snapshot_title, 'Unknown'),
                    COALESCE(mi.year, e.snapshot_year),
                    COALESCE(mi.poster_local_path, e.snapshot_poster_local_path),
                    e.status, e.logged_date, e.date_precision, e.is_rewatch,
                    e.tier, e.body, e.is_review, e.has_spoilers, e.created_at, e.updated_at,
                    CASE WHEN mi.id IS NULL THEN 0 ELSE 1 END
             FROM entries e
             LEFT JOIN media_items mi ON mi.id = e.media_item_id
             {}
             LIMIT 500",
            order_sql
        );
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let body: Option<String> = r.get(11)?;
                let tier: Option<String> = r.get(10)?;
                let is_review = r.get::<_, i64>(12)? != 0;
                let entry_kind =
                    derive_entry_kind(body.as_deref(), tier.as_deref(), is_review).to_string();
                Ok(DiaryEntryItem {
                    id: r.get(0)?,
                    media_item_id: r.get(1)?,
                    media_exists: r.get::<_, i64>(16)? != 0,
                    media_type: r.get(2)?,
                    title: r.get(3)?,
                    year: r.get(4)?,
                    poster_local_path: r.get(5)?,
                    status: r.get(6)?,
                    logged_date: r.get(7)?,
                    date_precision: r.get(8)?,
                    is_rewatch: r.get::<_, i64>(9)? != 0,
                    tier,
                    body,
                    is_review,
                    has_spoilers: r.get::<_, i64>(13)? != 0,
                    entry_kind,
                    created_at: r.get(14)?,
                    updated_at: r.get(15)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut all_items = Vec::new();
        for r in rows {
            all_items.push(r.map_err(|e| e.to_string())?);
        }

        let search_lc = query.search.as_ref().map(|s| s.trim().to_lowercase());
        let filtered = all_items
            .into_iter()
            .filter(|e| {
                if let Some(ref mt) = query.media_type {
                    if !mt.is_empty() && mt != "all" && e.media_type != *mt {
                        return false;
                    }
                }
                if let Some(ref et) = query.entry_type {
                    match et.as_str() {
                        "logs_only" if e.entry_kind != "log" => return false,
                        "reviews_only" if e.entry_kind == "log" => return false,
                        _ => {}
                    }
                }
                if let Some(ref st) = query.status {
                    if !st.is_empty() && st != "all" && e.status.as_deref() != Some(st.as_str()) {
                        return false;
                    }
                }
                if let Some(ref t) = query.tier {
                    if !t.is_empty() && t != "all" {
                        if t == "unrated" {
                            if e.tier.is_some() {
                                return false;
                            }
                        } else if e.tier.as_deref() != Some(t.as_str()) {
                            return false;
                        }
                    }
                }
                if let Some(ref q) = search_lc {
                    if !q.is_empty() {
                        let in_title = e.title.to_lowercase().contains(q);
                        let in_body = e
                            .body
                            .as_deref()
                            .map(|b| b.to_lowercase().contains(q))
                            .unwrap_or(false);
                        if !in_title && !in_body {
                            return false;
                        }
                    }
                }
                true
            })
            .collect();
        Ok(filtered)
    }

    pub fn apply_imported_tracker_fields(
        &self,
        media_id: i64,
        status: Option<&str>,
        want_to_watch: Option<bool>,
        planned_priority: Option<&str>,
        tier: Option<&str>,
        added_at: Option<&str>,
        completed_at: Option<&str>,
        skip_existing: bool,
    ) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let (prev_status, prev_want, prev_priority, prev_tier, prev_added, prev_completed): (
            String,
            i64,
            Option<String>,
            Option<String>,
            String,
            Option<String>,
        ) = conn
            .query_row(
                "SELECT track_status, want_to_watch, planned_priority, tier, added_at, completed_at FROM media_items WHERE id = ?1",
                params![media_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
            )
            .map_err(|e| e.to_string())?;

        let already_tracked = prev_status != "none" || prev_want != 0 || prev_tier.is_some();
        if skip_existing && already_tracked {
            return Ok(false);
        }

        let now = Utc::now().to_rfc3339();
        let next_status = status
            .filter(|s| {
                matches!(
                    *s,
                    "none" | "in_progress" | "planned" | "completed" | "on_hold" | "dropped"
                )
            })
            .unwrap_or(prev_status.as_str());
        let next_want = want_to_watch.unwrap_or(if next_status == "completed" {
            false
        } else if next_status == "planned" {
            true
        } else {
            prev_want != 0
        });
        let is_planned = next_status == "planned" || next_want;
        let next_priority: Option<&str> = if is_planned {
            planned_priority
                .filter(|p| matches!(*p, "up_next" | "high" | "normal"))
                .or(prev_priority.as_deref())
        } else {
            None
        };
        let next_tier = tier
            .filter(|t| {
                matches!(
                    *t,
                    "favorite" | "loved" | "liked" | "mixed" | "disliked"
                )
            })
            .or(prev_tier.as_deref());
        let next_added = added_at
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(prev_added.as_str());
        let next_comp = if next_status == "completed" {
            completed_at
                .filter(|s| !s.trim().is_empty())
                .map(|s| s.to_string())
                .or(prev_completed)
                .or_else(|| Some(now.clone()))
        } else {
            None
        };
        let legacy_status = tracker_to_legacy_status(next_status, next_want);

        conn.execute(
            "UPDATE media_items
             SET track_status = ?1,
                 watch_status = ?2,
                 want_to_watch = ?3,
                 planned_priority = ?4,
                 tier = ?5,
                 added_at = ?6,
                 completed_at = ?7,
                 last_watched_at = COALESCE(?7, last_watched_at),
                 updated_at = ?8,
                 sync_dirty = 1
             WHERE id = ?9",
            params![
                next_status,
                legacy_status,
                if next_want { 1 } else { 0 },
                next_priority,
                next_tier,
                next_added,
                next_comp,
                now,
                media_id
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(true)
    }

    pub fn import_watched_episodes(
        &self,
        media_item_id: i64,
        episodes: &[ImportEpisodeInput],
    ) -> Result<usize, String> {
        if episodes.is_empty() {
            return Ok(0);
        }
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = Utc::now().to_rfc3339();
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut inserted = 0usize;
        let mut latest_pair: Option<(i32, i32)> = None;

        for ep in episodes {
            let wat = ep
                .watched_at
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(&now);
            let changed = tx
                .execute(
                    "INSERT OR IGNORE INTO watched_episodes
                        (media_item_id, season_number, episode_number, episode_title, watched_at)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![
                        media_item_id,
                        ep.season_number,
                        ep.episode_number,
                        ep.episode_title,
                        wat
                    ],
                )
                .map_err(|e| e.to_string())?;
            inserted += changed;
            if changed > 0 {
                // A newly ticked playable clears its own bookmark.
                tx.execute(
                    "DELETE FROM playback_progress
                     WHERE media_item_id = ?1 AND season_number = ?2 AND episode_number = ?3",
                    params![media_item_id, ep.season_number, ep.episode_number],
                )
                .map_err(|e| e.to_string())?;
            }
            tx.execute(
                "UPDATE media_files SET watched = 1, last_watched_at = ?1
                 WHERE media_item_id = ?2 AND season = ?3 AND episode = ?4",
                params![wat, media_item_id, ep.season_number, ep.episode_number],
            )
            .map_err(|e| e.to_string())?;
            let cand = (ep.season_number, ep.episode_number);
            if latest_pair.map(|p| cand > p).unwrap_or(true) {
                latest_pair = Some(cand);
            }
        }
        if let Some((ls, le)) = latest_pair {
            tx.execute(
                "UPDATE media_items SET last_watched_season = ?1, last_watched_episode = ?2 WHERE id = ?3",
                params![ls, le, media_item_id],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        self.recompute_media_watch_status(&conn, media_item_id, Some(&now))?;
        Ok(inserted)
    }

    pub fn get_cached_response(&self, key: &str) -> Option<String> {
        let now = Utc::now().timestamp();
        let conn = self.conn.lock().ok()?;
        let mut stmt = conn
            .prepare_cached(
                "SELECT payload, expires_at FROM response_cache WHERE cache_key = ?1",
            )
            .ok()?;
        let row: Option<(String, i64)> = stmt
            .query_row(params![key], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()
            .ok()
            .flatten();
        match row {
            Some((payload, expires_at)) if expires_at > now => Some(payload),
            Some(_) => {
                let _ = conn.execute("DELETE FROM response_cache WHERE cache_key = ?1", params![key]);
                None
            }
            None => None,
        }
    }

    pub fn set_cached_response(&self, key: &str, payload: &str, ttl_secs: i64) {
        let now = Utc::now().timestamp();
        let expires_at = now + ttl_secs;
        if let Ok(conn) = self.conn.lock() {
            if let Ok(mut stmt) = conn.prepare_cached(
                "INSERT INTO response_cache (cache_key, payload, expires_at)
                 VALUES (?1, ?2, ?3)
                 ON CONFLICT(cache_key) DO UPDATE SET
                    payload = excluded.payload,
                    expires_at = excluded.expires_at",
            ) {
                let _ = stmt.execute(params![key, payload, expires_at]);
            }
            let _ = conn.execute(
                "DELETE FROM response_cache WHERE expires_at <= ?1",
                params![now],
            );
        }
    }

    fn slugify_list_name(name: &str) -> String {
        let mut slug = String::new();
        let mut prev_dash = false;
        for ch in name.trim().to_lowercase().chars() {
            if ch.is_ascii_alphanumeric() {
                slug.push(ch);
                prev_dash = false;
            } else if !prev_dash && !slug.is_empty() {
                slug.push('-');
                prev_dash = true;
            }
        }
        let slug = slug.trim_matches('-').to_string();
        if slug.is_empty() {
            "list".to_string()
        } else {
            slug
        }
    }

    fn next_unique_list_slug(&self, conn: &Connection, base_name: &str) -> Result<String, String> {
        let base = Self::slugify_list_name(base_name);
        let mut candidate = base.clone();
        let mut suffix = 2usize;
        loop {
            let exists: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM custom_lists WHERE slug = ?1)",
                    params![&candidate],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            if !exists {
                return Ok(candidate);
            }
            candidate = format!("{}-{}", base, suffix);
            suffix += 1;
        }
    }

    fn normalize_list_mode(mode: &str) -> &'static str {
        match mode.trim().to_lowercase().as_str() {
            "ranked" => "ranked",
            "tiered" => "tiered",
            _ => "standard",
        }
    }

    fn normalize_list_type(list_type: &str) -> &'static str {
        match list_type.trim().to_lowercase().as_str() {
            "person" => "person",
            _ => "media",
        }
    }

    fn normalize_list_tier(tier: Option<&str>) -> Option<String> {
        let t = tier?.trim().to_lowercase();
        match t.as_str() {
            "favorite" | "loved" | "liked" | "mixed" | "disliked" => Some(t),
            _ => None,
        }
    }

    fn fetch_list_summary_by_id(
        &self,
        conn: &Connection,
        list_id: i64,
    ) -> Result<CustomListSummary, String> {
        let mut row = conn
            .query_row(
                "SELECT cl.id, cl.name, cl.slug, cl.description, cl.list_mode,
                        COALESCE(cl.list_type, 'media') AS list_type,
                        cl.default_view_mode, cl.default_group_by, cl.created_at, cl.updated_at,
                        CASE
                          WHEN COALESCE(cl.list_type, 'media') = 'person' THEN
                            (SELECT COUNT(*) FROM custom_list_people clp WHERE clp.list_id = cl.id)
                          ELSE
                            (SELECT COUNT(*) FROM custom_list_items cli WHERE cli.list_id = cl.id)
                        END AS item_count
                 FROM custom_lists cl
                 WHERE cl.id = ?1",
                params![list_id],
                |r| {
                    Ok(CustomListSummary {
                        id: r.get(0)?,
                        name: r.get(1)?,
                        slug: r.get(2)?,
                        description: r.get(3)?,
                        list_mode: r.get(4)?,
                        list_type: r.get(5)?,
                        default_view_mode: r.get(6)?,
                        default_group_by: r.get(7)?,
                        created_at: r.get(8)?,
                        updated_at: r.get(9)?,
                        item_count: r.get(10)?,
                        preview_posters: Vec::new(),
                    })
                },
            )
            .map_err(|e| format!("List not found: {}", e))?;

        let posters: Vec<Option<String>> = if row.list_type == "person" {
            let mut poster_stmt = conn
                .prepare(
                    "SELECT profile_url
                     FROM custom_list_people
                     WHERE list_id = ?1
                     ORDER BY sort_order ASC, added_at ASC
                     LIMIT 4",
                )
                .map_err(|e| e.to_string())?;
            poster_stmt
                .query_map(params![list_id], |r| r.get::<_, Option<String>>(0))
                .map_err(|e| e.to_string())?
                .filter_map(|r| r.ok())
                .collect()
        } else {
            let mut poster_stmt = conn
                .prepare(
                    "SELECT mi.poster_local_path
                     FROM custom_list_items cli
                     JOIN media_items mi ON mi.id = cli.media_item_id
                     WHERE cli.list_id = ?1
                     ORDER BY cli.sort_order ASC, cli.added_at ASC
                     LIMIT 4",
                )
                .map_err(|e| e.to_string())?;
            poster_stmt
                .query_map(params![list_id], |r| r.get::<_, Option<String>>(0))
                .map_err(|e| e.to_string())?
                .filter_map(|r| r.ok())
                .collect()
        };
        row.preview_posters = posters;
        Ok(row)
    }

    pub fn list_custom_lists(&self) -> Result<Vec<CustomListSummary>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT id FROM custom_lists ORDER BY updated_at DESC, id DESC")
            .map_err(|e| e.to_string())?;
        let ids: Vec<i64> = stmt
            .query_map([], |r| r.get(0))
            .map_err(|e| e.to_string())?
            .filter_map(|r| r.ok())
            .collect();
        drop(stmt);

        let mut lists = Vec::with_capacity(ids.len());
        for id in ids {
            if let Ok(summary) = self.fetch_list_summary_by_id(&conn, id) {
                lists.push(summary);
            }
        }
        Ok(lists)
    }

    pub fn create_custom_list(
        &self,
        name: &str,
        description: Option<&str>,
        list_mode: &str,
        list_type: &str,
    ) -> Result<CustomListSummary, String> {
        let clean_name = name.trim();
        if clean_name.is_empty() {
            return Err("List name cannot be empty".to_string());
        }
        let clean_desc = description
            .map(|d| d.trim().to_string())
            .filter(|d| !d.is_empty());
        let mode = Self::normalize_list_mode(list_mode);
        let ltype = Self::normalize_list_type(list_type);
        let default_view = "minimal";
        let default_group = if mode == "tiered" { "curator_tier" } else { "none" };
        let now = Utc::now().to_rfc3339();

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let slug = self.next_unique_list_slug(&conn, clean_name)?;
        conn.execute(
            "INSERT INTO custom_lists (name, slug, description, list_mode, list_type, default_view_mode, default_group_by, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![clean_name, slug, clean_desc, mode, ltype, default_view, default_group, now, now],
        )
        .map_err(|e| e.to_string())?;
        let id = conn.last_insert_rowid();
        self.fetch_list_summary_by_id(&conn, id)
    }

    pub fn update_custom_list(
        &self,
        list_id: i64,
        name: &str,
        description: Option<&str>,
        list_mode: &str,
        default_view_mode: Option<&str>,
        default_group_by: Option<&str>,
    ) -> Result<CustomListSummary, String> {
        let clean_name = name.trim();
        if clean_name.is_empty() {
            return Err("List name cannot be empty".to_string());
        }
        let clean_desc = description
            .map(|d| d.trim().to_string())
            .filter(|d| !d.is_empty());
        let mode = Self::normalize_list_mode(list_mode);
        let now = Utc::now().to_rfc3339();

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let existing = self.fetch_list_summary_by_id(&conn, list_id)?;
        let view_mode = default_view_mode
            .map(|v| v.trim().to_string())
            .filter(|v| matches!(v.as_str(), "minimal" | "detailed" | "mini" | "notes"))
            .unwrap_or(existing.default_view_mode);
        let group_by = default_group_by
            .map(|g| g.trim().to_string())
            .filter(|g| {
                matches!(
                    g.as_str(),
                    "none" | "curator_tier" | "status" | "media_type" | "decade" | "department"
                )
            })
            .unwrap_or(existing.default_group_by);

        conn.execute(
            "UPDATE custom_lists
             SET name = ?1, description = ?2, list_mode = ?3, default_view_mode = ?4, default_group_by = ?5, updated_at = ?6
             WHERE id = ?7",
            params![clean_name, clean_desc, mode, view_mode, group_by, now, list_id],
        )
        .map_err(|e| e.to_string())?;
        self.fetch_list_summary_by_id(&conn, list_id)
    }

    pub fn delete_custom_list(&self, list_id: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM custom_lists WHERE id = ?1", params![list_id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn duplicate_custom_list(
        &self,
        list_id: i64,
        new_name: Option<&str>,
    ) -> Result<CustomListSummary, String> {
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let src = self.fetch_list_summary_by_id(&conn, list_id)?;
        let target_name = new_name
            .map(|n| n.trim().to_string())
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| format!("{} (Copy)", src.name));
        let slug = self.next_unique_list_slug(&conn, &target_name)?;

        conn.execute(
            "INSERT INTO custom_lists (name, slug, description, list_mode, list_type, default_view_mode, default_group_by, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                target_name,
                slug,
                src.description,
                src.list_mode,
                src.list_type,
                src.default_view_mode,
                src.default_group_by,
                now,
                now
            ],
        )
        .map_err(|e| e.to_string())?;
        let new_id = conn.last_insert_rowid();

        if src.list_type == "person" {
            conn.execute(
                "INSERT INTO custom_list_people (list_id, tmdb_person_id, name, department, known_for, profile_url, notes, tier, sort_order, added_at)
                 SELECT ?1, tmdb_person_id, name, department, known_for, profile_url, notes, tier, sort_order, ?2
                 FROM custom_list_people
                 WHERE list_id = ?3
                 ORDER BY sort_order ASC, id ASC",
                params![new_id, now, list_id],
            )
            .map_err(|e| e.to_string())?;
        } else {
            conn.execute(
                "INSERT INTO custom_list_items (list_id, media_item_id, notes, tier, sort_order, added_at)
                 SELECT ?1, media_item_id, notes, tier, sort_order, ?2
                 FROM custom_list_items
                 WHERE list_id = ?3
                 ORDER BY sort_order ASC, id ASC",
                params![new_id, now, list_id],
            )
            .map_err(|e| e.to_string())?;
        }

        self.fetch_list_summary_by_id(&conn, new_id)
    }

    pub fn get_custom_list_detail(&self, list_id: i64) -> Result<CustomListDetail, String> {
        let all_media = self.list_media(&MediaQuery::default())?;
        let media_map: std::collections::HashMap<i64, MediaItem> =
            all_media.into_iter().map(|m| (m.id, m)).collect();

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let list = self.fetch_list_summary_by_id(&conn, list_id)?;

        let mut items = Vec::new();
        let mut people = Vec::new();

        if list.list_type == "person" {
            let mut stmt = conn
                .prepare(
                    "SELECT id, list_id, tmdb_person_id, name, department, known_for, profile_url, notes, tier, sort_order, added_at
                     FROM custom_list_people
                     WHERE list_id = ?1
                     ORDER BY sort_order ASC, added_at ASC, id ASC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![list_id], |r| {
                    Ok(CustomListPersonView {
                        id: r.get(0)?,
                        list_id: r.get(1)?,
                        tmdb_person_id: r.get(2)?,
                        name: r.get(3)?,
                        department: r.get(4)?,
                        known_for: r.get(5)?,
                        profile_url: r.get(6)?,
                        notes: r.get(7)?,
                        tier: r.get(8)?,
                        sort_order: r.get(9)?,
                        added_at: r.get(10)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            for row in rows {
                people.push(row.map_err(|e| e.to_string())?);
            }
        } else {
            let mut stmt = conn
                .prepare(
                    "SELECT id, list_id, media_item_id, notes, tier, sort_order, added_at
                     FROM custom_list_items
                     WHERE list_id = ?1
                     ORDER BY sort_order ASC, added_at ASC, id ASC",
                )
                .map_err(|e| e.to_string())?;

            let rows = stmt
                .query_map(params![list_id], |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, i64>(1)?,
                        r.get::<_, i64>(2)?,
                        r.get::<_, Option<String>>(3)?,
                        r.get::<_, Option<String>>(4)?,
                        r.get::<_, i64>(5)?,
                        r.get::<_, String>(6)?,
                    ))
                })
                .map_err(|e| e.to_string())?;

            for row in rows {
                let (id, lid, mid, notes, tier, sort_order, added_at) =
                    row.map_err(|e| e.to_string())?;
                if let Some(media) = media_map.get(&mid).cloned() {
                    items.push(CustomListItemView {
                        id,
                        list_id: lid,
                        media_item_id: mid,
                        notes,
                        tier,
                        sort_order,
                        added_at,
                        media,
                    });
                }
            }
        }

        Ok(CustomListDetail { list, items, people })
    }

    pub fn add_media_ids_to_list(
        &self,
        list_id: i64,
        items: &[(i64, Option<String>, Option<String>, Option<i64>)],
    ) -> Result<usize, String> {
        if items.is_empty() {
            return Ok(0);
        }
        let now = Utc::now().to_rfc3339();
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;

        let max_order: i64 = tx
            .query_row(
                "SELECT COALESCE(MAX(sort_order), -1) FROM custom_list_items WHERE list_id = ?1",
                params![list_id],
                |r| r.get(0),
            )
            .unwrap_or(-1);
        let mut next_order = max_order + 1;
        let mut inserted = 0usize;

        for (media_id, notes, tier, explicit_order) in items {
            let norm_tier = Self::normalize_list_tier(tier.as_deref());
            let clean_notes = notes
                .as_ref()
                .map(|n| n.trim().to_string())
                .filter(|n| !n.is_empty());
            let order_val = explicit_order.unwrap_or(next_order);
            if explicit_order.is_none() {
                next_order += 1;
            }
            let changed = tx
                .execute(
                    "INSERT INTO custom_list_items (list_id, media_item_id, notes, tier, sort_order, added_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                     ON CONFLICT(list_id, media_item_id) DO NOTHING",
                    params![list_id, media_id, clean_notes, norm_tier, order_val, now],
                )
                .map_err(|e| e.to_string())?;
            inserted += changed;
        }

        tx.execute(
            "UPDATE custom_lists SET updated_at = ?1 WHERE id = ?2",
            params![now, list_id],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(inserted)
    }

    pub fn remove_items_from_list(
        &self,
        list_id: i64,
        media_item_ids: &[i64],
    ) -> Result<usize, String> {
        if media_item_ids.is_empty() {
            return Ok(0);
        }
        let now = Utc::now().to_rfc3339();
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut removed = 0usize;
        for mid in media_item_ids {
            removed += tx
                .execute(
                    "DELETE FROM custom_list_items WHERE list_id = ?1 AND media_item_id = ?2",
                    params![list_id, mid],
                )
                .map_err(|e| e.to_string())?;
        }
        tx.execute(
            "UPDATE custom_lists SET updated_at = ?1 WHERE id = ?2",
            params![now, list_id],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(removed)
    }

    pub fn update_list_item(
        &self,
        list_id: i64,
        media_item_id: i64,
        notes: Option<String>,
        tier: Option<String>,
        clear_tier: bool,
    ) -> Result<(), String> {
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        if let Some(n) = notes {
            let clean = if n.trim().is_empty() {
                None
            } else {
                Some(n.trim().to_string())
            };
            conn.execute(
                "UPDATE custom_list_items SET notes = ?1 WHERE list_id = ?2 AND media_item_id = ?3",
                params![clean, list_id, media_item_id],
            )
            .map_err(|e| e.to_string())?;
        }
        if clear_tier || tier.is_some() {
            let norm_tier = if clear_tier {
                None
            } else {
                Self::normalize_list_tier(tier.as_deref())
            };
            conn.execute(
                "UPDATE custom_list_items SET tier = ?1 WHERE list_id = ?2 AND media_item_id = ?3",
                params![norm_tier, list_id, media_item_id],
            )
            .map_err(|e| e.to_string())?;
        }
        conn.execute(
            "UPDATE custom_lists SET updated_at = ?1 WHERE id = ?2",
            params![now, list_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn reorder_list_items(
        &self,
        list_id: i64,
        ordered_media_item_ids: &[i64],
    ) -> Result<(), String> {
        let now = Utc::now().to_rfc3339();
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        for (idx, mid) in ordered_media_item_ids.iter().enumerate() {
            tx.execute(
                "UPDATE custom_list_items SET sort_order = ?1 WHERE list_id = ?2 AND media_item_id = ?3",
                params![idx as i64, list_id, mid],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.execute(
            "UPDATE custom_lists SET updated_at = ?1 WHERE id = ?2",
            params![now, list_id],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn bulk_set_list_item_tier(
        &self,
        list_id: i64,
        media_item_ids: &[i64],
        tier: Option<&str>,
    ) -> Result<usize, String> {
        if media_item_ids.is_empty() {
            return Ok(0);
        }
        let now = Utc::now().to_rfc3339();
        let norm_tier = Self::normalize_list_tier(tier);
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut updated = 0usize;
        for mid in media_item_ids {
            updated += tx
                .execute(
                    "UPDATE custom_list_items SET tier = ?1 WHERE list_id = ?2 AND media_item_id = ?3",
                    params![norm_tier, list_id, mid],
                )
                .map_err(|e| e.to_string())?;
        }
        tx.execute(
            "UPDATE custom_lists SET updated_at = ?1 WHERE id = ?2",
            params![now, list_id],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(updated)
    }

    pub fn get_lists_for_media(
        &self,
        media_item_ids: &[i64],
    ) -> Result<Vec<ListMembershipInfo>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT cl.id, cl.name, cl.list_mode, COALESCE(cl.list_type, 'media') AS list_type,
                        (SELECT COUNT(*) FROM custom_list_items cli WHERE cli.list_id = cl.id) AS item_count
                 FROM custom_lists cl
                 WHERE COALESCE(cl.list_type, 'media') = 'media'
                 ORDER BY cl.updated_at DESC, cl.id DESC",
            )
            .map_err(|e| e.to_string())?;
        let lists: Vec<(i64, String, String, String, i64)> = stmt
            .query_map([], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
            })
            .map_err(|e| e.to_string())?
            .filter_map(|r| r.ok())
            .collect();
        drop(stmt);

        let id_set: std::collections::HashSet<i64> = media_item_ids.iter().copied().collect();
        let mut result = Vec::with_capacity(lists.len());
        for (list_id, name, list_mode, list_type, item_count) in lists {
            let included_count = if id_set.is_empty() {
                0
            } else {
                let mut m_stmt = conn
                    .prepare("SELECT media_item_id FROM custom_list_items WHERE list_id = ?1")
                    .map_err(|e| e.to_string())?;
                m_stmt
                    .query_map(params![list_id], |r| r.get::<_, i64>(0))
                    .map_err(|e| e.to_string())?
                    .filter_map(|r| r.ok())
                    .filter(|mid| id_set.contains(mid))
                    .count()
            };
            result.push(ListMembershipInfo {
                list_id,
                name,
                list_mode,
                list_type,
                item_count,
                included_count,
            });
        }
        Ok(result)
    }

    pub fn add_people_to_list(
        &self,
        list_id: i64,
        people: &[ListPersonInput],
    ) -> Result<usize, String> {
        if people.is_empty() {
            return Ok(0);
        }
        let now = Utc::now().to_rfc3339();
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;

        let max_order: i64 = tx
            .query_row(
                "SELECT COALESCE(MAX(sort_order), -1) FROM custom_list_people WHERE list_id = ?1",
                params![list_id],
                |r| r.get(0),
            )
            .unwrap_or(-1);
        let mut next_order = max_order + 1;
        let mut inserted = 0usize;

        for p in people {
            let name = p.name.trim();
            if name.is_empty() {
                continue;
            }
            let norm_tier = Self::normalize_list_tier(p.tier.as_deref());
            let clean_notes = p
                .notes
                .as_ref()
                .map(|n| n.trim().to_string())
                .filter(|n| !n.is_empty());
            let order_val = p.sort_order.unwrap_or(next_order);
            if p.sort_order.is_none() {
                next_order += 1;
            }
            inserted += tx
                .execute(
                    "INSERT INTO custom_list_people
                     (list_id, tmdb_person_id, name, department, known_for, profile_url, notes, tier, sort_order, added_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                     ON CONFLICT(list_id, name) DO NOTHING",
                    params![
                        list_id,
                        p.tmdb_person_id,
                        name,
                        p.department.as_deref(),
                        p.known_for.as_deref(),
                        p.profile_url.as_deref(),
                        clean_notes,
                        norm_tier,
                        order_val,
                        now
                    ],
                )
                .map_err(|e| e.to_string())?;
        }

        tx.execute(
            "UPDATE custom_lists SET updated_at = ?1 WHERE id = ?2",
            params![now, list_id],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(inserted)
    }

    pub fn remove_people_from_list(
        &self,
        list_id: i64,
        person_row_ids: &[i64],
    ) -> Result<usize, String> {
        if person_row_ids.is_empty() {
            return Ok(0);
        }
        let now = Utc::now().to_rfc3339();
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut removed = 0usize;
        for pid in person_row_ids {
            removed += tx
                .execute(
                    "DELETE FROM custom_list_people WHERE list_id = ?1 AND id = ?2",
                    params![list_id, pid],
                )
                .map_err(|e| e.to_string())?;
        }
        tx.execute(
            "UPDATE custom_lists SET updated_at = ?1 WHERE id = ?2",
            params![now, list_id],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(removed)
    }

    pub fn update_list_person(
        &self,
        list_id: i64,
        person_row_id: i64,
        notes: Option<String>,
        tier: Option<String>,
        clear_tier: bool,
    ) -> Result<(), String> {
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        if let Some(n) = notes {
            let clean = if n.trim().is_empty() {
                None
            } else {
                Some(n.trim().to_string())
            };
            conn.execute(
                "UPDATE custom_list_people SET notes = ?1 WHERE list_id = ?2 AND id = ?3",
                params![clean, list_id, person_row_id],
            )
            .map_err(|e| e.to_string())?;
        }
        if clear_tier || tier.is_some() {
            let norm_tier = if clear_tier {
                None
            } else {
                Self::normalize_list_tier(tier.as_deref())
            };
            conn.execute(
                "UPDATE custom_list_people SET tier = ?1 WHERE list_id = ?2 AND id = ?3",
                params![norm_tier, list_id, person_row_id],
            )
            .map_err(|e| e.to_string())?;
        }
        conn.execute(
            "UPDATE custom_lists SET updated_at = ?1 WHERE id = ?2",
            params![now, list_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn reorder_list_people(
        &self,
        list_id: i64,
        ordered_person_row_ids: &[i64],
    ) -> Result<(), String> {
        let now = Utc::now().to_rfc3339();
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        for (idx, pid) in ordered_person_row_ids.iter().enumerate() {
            tx.execute(
                "UPDATE custom_list_people SET sort_order = ?1 WHERE list_id = ?2 AND id = ?3",
                params![idx as i64, list_id, pid],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.execute(
            "UPDATE custom_lists SET updated_at = ?1 WHERE id = ?2",
            params![now, list_id],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn bulk_set_list_person_tier(
        &self,
        list_id: i64,
        person_row_ids: &[i64],
        tier: Option<&str>,
    ) -> Result<usize, String> {
        if person_row_ids.is_empty() {
            return Ok(0);
        }
        let now = Utc::now().to_rfc3339();
        let norm_tier = Self::normalize_list_tier(tier);
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut updated = 0usize;
        for pid in person_row_ids {
            updated += tx
                .execute(
                    "UPDATE custom_list_people SET tier = ?1 WHERE list_id = ?2 AND id = ?3",
                    params![norm_tier, list_id, pid],
                )
                .map_err(|e| e.to_string())?;
        }
        tx.execute(
            "UPDATE custom_lists SET updated_at = ?1 WHERE id = ?2",
            params![now, list_id],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(updated)
    }

    pub fn get_library_stats(
        &self,
        media_type: Option<&str>,
        timeframe: Option<&str>,
    ) -> Result<LibraryStats, String> {
        let mut all_media = self.list_media(&MediaQuery::default())?;
        let mt_filter = media_type.unwrap_or("all");
        if mt_filter == "movie" || mt_filter == "tv" {
            all_media.retain(|m| m.media_type == mt_filter);
        }

        let now = Utc::now();
        let current_year = now.format("%Y").to_string();
        let past_year_cutoff = (now - chrono::Duration::days(365))
            .format("%Y-%m-%d")
            .to_string();
        let past_30_cutoff = (now - chrono::Duration::days(30))
            .format("%Y-%m-%d")
            .to_string();
        let tf = timeframe.unwrap_or("all").trim();

        let date_in_timeframe = |raw_date: Option<&str>| -> bool {
            if tf == "all" || tf.is_empty() {
                return true;
            }
            let d = match raw_date {
                Some(s) if s.len() >= 4 => &s[..s.len().min(10)],
                _ => return false,
            };
            match tf {
                "this_year" => d.starts_with(&current_year),
                "past_year" => d >= past_year_cutoff.as_str(),
                "past_30_days" => d >= past_30_cutoff.as_str(),
                year if year.len() == 4 && year.chars().all(|c| c.is_ascii_digit()) => {
                    d.starts_with(year)
                }
                _ => true,
            }
        };

        // Keep only tracked items (or items with files if untracked? No, stats are for tracked titles)
        let tracked: Vec<&MediaItem> = all_media
            .iter()
            .filter(|m| {
                let is_tracked = m.track_status != "none"
                    || m.want_to_watch
                    || m.is_favorite
                    || m.tier.is_some();
                if !is_tracked {
                    return false;
                }
                if tf == "all" || tf.is_empty() {
                    return true;
                }
                date_in_timeframe(m.completed_at.as_deref())
                    || date_in_timeframe(m.last_watched_at.as_deref())
                    || date_in_timeframe(Some(m.added_at.as_str()))
            })
            .collect();

        let mut movies_count = 0i64;
        let mut tv_count = 0i64;
        let mut on_disk_count = 0i64;
        let mut off_disk_count = 0i64;
        let mut completed_count = 0i64;
        let mut in_progress_count = 0i64;
        let mut planned_count = 0i64;
        let mut planned_up_next = 0i64;
        let mut planned_high = 0i64;
        let mut planned_normal = 0i64;
        let mut on_hold_count = 0i64;
        let mut dropped_count = 0i64;
        let mut total_watch_minutes = 0i64;
        let mut episodes_watched = 0i64;
        let mut tier_favorite = 0i64;
        let mut tier_loved = 0i64;
        let mut tier_liked = 0i64;
        let mut tier_mixed = 0i64;
        let mut tier_disliked = 0i64;
        let mut tier_unrated = 0i64;

        let mut genre_counts: std::collections::HashMap<String, i64> =
            std::collections::HashMap::new();
        let mut director_counts: std::collections::HashMap<String, i64> =
            std::collections::HashMap::new();
        let mut decade_counts: std::collections::BTreeMap<i32, i64> =
            std::collections::BTreeMap::new();

        for m in &tracked {
            if m.media_type == "tv" {
                tv_count += 1;
            } else {
                movies_count += 1;
            }
            if m.file_count > 0 {
                on_disk_count += 1;
            } else {
                off_disk_count += 1;
            }

            let status = if m.track_status == "none" && m.want_to_watch {
                "planned"
            } else {
                m.track_status.as_str()
            };
            match status {
                "completed" => {
                    completed_count += 1;
                    if m.media_type == "movie" {
                        total_watch_minutes += i64::from(m.runtime.unwrap_or(110));
                    }
                }
                "in_progress" => in_progress_count += 1,
                "planned" => {
                    planned_count += 1;
                    match m.planned_priority.as_deref() {
                        Some("up_next") => planned_up_next += 1,
                        Some("high") => planned_high += 1,
                        _ => planned_normal += 1,
                    }
                }
                "on_hold" => on_hold_count += 1,
                "dropped" => dropped_count += 1,
                _ => {}
            }

            if m.media_type == "tv" {
                let eps = m.watched_episodes;
                episodes_watched += eps;
                let ep_runtime = i64::from(m.runtime.filter(|&r| r > 0 && r <= 120).unwrap_or(42));
                total_watch_minutes += eps * ep_runtime;
            }

            match m.tier.as_deref() {
                Some("favorite") => tier_favorite += 1,
                Some("loved") => tier_loved += 1,
                Some("liked") => tier_liked += 1,
                Some("mixed") => tier_mixed += 1,
                Some("disliked") => tier_disliked += 1,
                _ => tier_unrated += 1,
            }

            for g in &m.genres {
                let clean = g.trim();
                if !clean.is_empty() {
                    *genre_counts.entry(clean.to_string()).or_insert(0) += 1;
                }
            }
            if let Some(dir) = &m.director {
                for d in dir.split(',') {
                    let clean = d.trim();
                    if !clean.is_empty() {
                        *director_counts.entry(clean.to_string()).or_insert(0) += 1;
                    }
                }
            }
            if let Some(y) = m.year {
                if y >= 1900 {
                    let dec = (y / 10) * 10;
                    *decade_counts.entry(dec).or_insert(0) += 1;
                }
            }
        }

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT COALESCE(mi.media_type, e.snapshot_media_type, 'movie'),
                        COALESCE(mi.runtime, e.snapshot_runtime),
                        e.logged_date, e.created_at, e.is_rewatch, e.is_review
                 FROM entries e
                 LEFT JOIN media_items mi ON mi.id = e.media_item_id",
            )
            .map_err(|e| e.to_string())?;

        let mut entries_count = 0i64;
        let mut reviews_count = 0i64;
        let mut rewatches_count = 0i64;
        let mut activity_map: std::collections::BTreeMap<String, i64> =
            std::collections::BTreeMap::new();
        let mut years_set: std::collections::BTreeSet<i32> = std::collections::BTreeSet::new();

        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<i32>>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, i64>(4)? != 0,
                    r.get::<_, i64>(5)? != 0,
                ))
            })
            .map_err(|e| e.to_string())?;

        for row in rows {
            let (mtype, runtime, logged_date, created_at, is_rewatch, is_review) =
                row.map_err(|e| e.to_string())?;
            if (mt_filter == "movie" || mt_filter == "tv") && mtype != mt_filter {
                continue;
            }
            let effective_date = logged_date
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| &created_at[..created_at.len().min(10)]);

            if let Ok(yr) = effective_date[..effective_date.len().min(4)].parse::<i32>() {
                if yr >= 1950 {
                    years_set.insert(yr);
                }
            }

            if !date_in_timeframe(Some(effective_date)) {
                continue;
            }

            entries_count += 1;
            if is_review {
                reviews_count += 1;
            }
            if is_rewatch {
                rewatches_count += 1;
                if mtype == "movie" {
                    total_watch_minutes += i64::from(runtime.unwrap_or(110));
                }
            }

            if effective_date.len() >= 7 {
                let ym = effective_date[..7].to_string();
                *activity_map.entry(ym).or_insert(0) += 1;
            }
        }

        let mut top_genres: Vec<StatCountItem> = genre_counts
            .into_iter()
            .map(|(label, count)| StatCountItem { label, count })
            .collect();
        top_genres.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.label.cmp(&b.label)));
        top_genres.truncate(10);

        let mut top_directors: Vec<StatCountItem> = director_counts
            .into_iter()
            .map(|(label, count)| StatCountItem { label, count })
            .collect();
        top_directors.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.label.cmp(&b.label)));
        top_directors.truncate(10);

        let decades: Vec<StatCountItem> = decade_counts
            .into_iter()
            .map(|(dec, count)| StatCountItem {
                label: format!("{}s", dec),
                count,
            })
            .collect();

        let activity: Vec<StatsActivityBucket> = activity_map
            .into_iter()
            .rev()
            .take(12)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .map(|(period, count)| StatsActivityBucket { period, count })
            .collect();

        let available_years: Vec<i32> = years_set.into_iter().rev().collect();

        Ok(LibraryStats {
            total_tracked: tracked.len() as i64,
            movies_count,
            tv_count,
            on_disk_count,
            off_disk_count,
            completed_count,
            in_progress_count,
            planned_count,
            planned_up_next,
            planned_high,
            planned_normal,
            on_hold_count,
            dropped_count,
            total_watch_minutes,
            episodes_watched,
            entries_count,
            reviews_count,
            rewatches_count,
            tier_favorite,
            tier_loved,
            tier_liked,
            tier_mixed,
            tier_disliked,
            tier_unrated,
            top_genres,
            top_directors,
            decades,
            activity,
            available_years,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn progress(position_ms: i64, duration_ms: Option<i64>, finished: bool) -> PlaybackProgress {
        PlaybackProgress {
            media_item_id: 1,
            season_number: 0,
            episode_number: 0,
            position_ms,
            duration_ms,
            watch_seconds: 0,
            finished_at: finished.then(|| "2026-01-01T00:00:00Z".to_string()),
            updated_at: "2026-01-01T00:00:00Z".to_string(),
        }
    }

    #[test]
    fn resume_position_rules() {
        // No row -> start from the beginning.
        assert_eq!(resume_position(None, Some(7_200_000)), 0);
        // Below 15 s -> start from the beginning; 15 s exactly resumes.
        assert_eq!(
            resume_position(Some(&progress(14_999, Some(7_200_000), false)), None),
            0
        );
        assert_eq!(
            resume_position(Some(&progress(15_000, Some(7_200_000), false)), None),
            15_000
        );
        // Saved position is returned while outside the last 60 s.
        assert_eq!(
            resume_position(Some(&progress(600_000, Some(7_200_000), false)), Some(7_200_000)),
            600_000
        );
        // Inside the last 60 s -> start from the beginning; exactly 60 s left resumes.
        assert_eq!(
            resume_position(Some(&progress(7_140_001, Some(7_200_000), false)), None),
            0
        );
        assert_eq!(
            resume_position(Some(&progress(7_140_000, Some(7_200_000), false)), None),
            7_140_000
        );
        // Finished row -> start from the beginning.
        assert_eq!(
            resume_position(Some(&progress(600_000, Some(7_200_000), true)), None),
            0
        );
        // A known duration passed in wins over the duration saved on the row.
        assert_eq!(
            resume_position(Some(&progress(600_000, Some(7_200_000), false)), Some(610_000)),
            0
        );
        // No duration anywhere -> the saved position is used.
        assert_eq!(
            resume_position(Some(&progress(600_000, None, false)), None),
            600_000
        );
    }

    #[test]
    fn completion_rules() {
        let hour = Some(3_600_000.0);
        // The last minute of the duration completes; just before does not.
        assert!(!is_completion(3_539_999.0, hour, false));
        assert!(is_completion(3_540_000.0, hour, false));
        // 90 % is still mid-playback: with ten minutes left nothing is marked.
        assert!(!is_completion(3_240_000.0, hour, false));
        // EOF completes even when the position never reached the tail.
        assert!(is_completion(10_000.0, hour, true));
        // Duration must be known and at least 60 s.
        assert!(!is_completion(3_600_000.0, None, true));
        assert!(!is_completion(59_000.0, Some(59_000.0), true));
        assert!(!is_completion(59_999.0, Some(59_999.0), false));
        assert!(is_completion(60_000.0, Some(60_000.0), true));
        // Very short playables use the last 10 % instead of a full minute.
        assert!(!is_completion(53_999.0, Some(60_000.0), false));
        assert!(is_completion(54_000.0, Some(60_000.0), false));
    }

    #[test]
    fn completion_tracker_reports_only_once_per_session() {
        let mut tracker = CompletionTracker::default();
        assert!(!tracker.observe(1_000.0, Some(60_000.0), false));
        assert!(!tracker.completed());
        assert!(tracker.observe(55_000.0, Some(60_000.0), false));
        assert!(tracker.completed());
        // Further observations in the same session never report again.
        assert!(!tracker.observe(56_000.0, Some(60_000.0), false));
        assert!(!tracker.observe(60_000.0, Some(60_000.0), true));
    }

    fn memory_db() -> Database {
        let conn = Connection::open_in_memory().expect("open in-memory db");
        conn.execute_batch(
            "PRAGMA foreign_keys = ON;
             CREATE TABLE media_items (
                 id INTEGER PRIMARY KEY AUTOINCREMENT,
                 media_type TEXT NOT NULL,
                 title TEXT NOT NULL,
                 added_at TEXT NOT NULL
             );
             INSERT INTO media_items (media_type, title, added_at)
             VALUES ('movie', 'Test Movie', '2026-01-01T00:00:00Z');",
        )
        .expect("base schema");
        conn.execute_batch(PLAYBACK_PROGRESS_SQL)
            .expect("playback schema");
        conn.execute_batch(SUBTITLE_PREFS_SQL)
            .expect("subtitle prefs schema");
        let (manual_undo, playback_undo) = new_undo_maps();
        Database {
            conn: Mutex::new(conn),
            shared_keys_path: None,
            manual_undo,
            playback_undo,
        }
    }

    #[test]
    fn playback_progress_round_trips_and_accumulates_watch_time() {
        let db = memory_db();
        let empty = db.get_playback_state(1, 0, 0, None).unwrap();
        assert!(empty.progress.is_none());
        assert_eq!(empty.resume_position_ms, 0);

        db.save_playback_progress(1, 0, 0, 600_000, Some(7_200_000), 5)
            .unwrap();
        let state = db.get_playback_state(1, 0, 0, None).unwrap();
        let row = state.progress.expect("row saved");
        assert_eq!(row.media_item_id, 1);
        assert_eq!(row.position_ms, 600_000);
        assert_eq!(row.duration_ms, Some(7_200_000));
        assert_eq!(row.watch_seconds, 5);
        assert_eq!(row.finished_at, None);
        assert_eq!(state.resume_position_ms, 600_000);

        // Upsert keeps one row, replaces the position, keeps the duration when
        // none is sent and adds the played seconds.
        db.save_playback_progress(1, 0, 0, 605_000, None, 5).unwrap();
        let state = db.get_playback_state(1, 0, 0, None).unwrap();
        let row = state.progress.unwrap();
        assert_eq!(row.position_ms, 605_000);
        assert_eq!(row.duration_ms, Some(7_200_000));
        assert_eq!(row.watch_seconds, 10);
        assert_eq!(state.resume_position_ms, 605_000);

        // Episode rows are keyed separately from the movie row.
        db.save_playback_progress(1, 1, 2, 300_000, Some(2_700_000), 5)
            .unwrap();
        assert_eq!(
            db.get_playback_state(1, 1, 2, None)
                .unwrap()
                .progress
                .unwrap()
                .position_ms,
            300_000
        );
        assert_eq!(
            db.get_playback_state(1, 0, 0, None)
                .unwrap()
                .progress
                .unwrap()
                .position_ms,
            605_000
        );

        // Clearing removes only that playable's bookmark.
        db.clear_playback_state(1, 0, 0).unwrap();
        let cleared = db.get_playback_state(1, 0, 0, None).unwrap();
        assert!(cleared.progress.is_none());
        assert_eq!(cleared.resume_position_ms, 0);
        assert!(db.get_playback_state(1, 1, 2, None).unwrap().progress.is_some());
    }

    #[test]
    fn playback_progress_heartbeat_clears_finished_and_finished_rows_do_not_resume() {
        let db = memory_db();
        db.save_playback_progress(1, 0, 0, 7_100_000, Some(7_200_000), 5)
            .unwrap();
        // A finished row (complete_playable arrives in B3).
        {
            let conn = db.conn.lock().unwrap();
            conn.execute(
                "UPDATE playback_progress
                 SET finished_at = '2026-01-02T00:00:00Z', position_ms = 0
                 WHERE media_item_id = 1",
                [],
            )
            .unwrap();
        }
        let finished = db.get_playback_state(1, 0, 0, Some(7_200_000)).unwrap();
        let row = finished.progress.clone().unwrap();
        assert!(row.finished_at.is_some());
        assert_eq!(finished.resume_position_ms, 0);

        // First heartbeat of a rewatch clears finished_at and keeps the watch
        // total growing; a 5 s position is below the resume threshold.
        db.save_playback_progress(1, 0, 0, 5_000, Some(7_200_000), 5)
            .unwrap();
        let rewatch = db.get_playback_state(1, 0, 0, Some(7_200_000)).unwrap();
        let row = rewatch.progress.unwrap();
        assert_eq!(row.finished_at, None);
        assert_eq!(row.position_ms, 5_000);
        assert_eq!(row.watch_seconds, 10);
        assert_eq!(rewatch.resume_position_ms, 0);
    }

    #[test]
    fn playback_progress_schema_is_added_to_an_existing_database() {
        let unique = format!(
            "watchflow-playback-schema-{}-{}.db",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap_or(0)
        );
        let path = std::env::temp_dir().join(&unique);
        {
            // Existing database from before the player existed.
            let db = Database::init(path.clone()).unwrap();
            db.conn
                .lock()
                .unwrap()
                .execute_batch("DROP TABLE playback_progress")
                .unwrap();
        }
        {
            // Reopening adds the table and index again without touching data.
            let db = Database::init(path.clone()).unwrap();
            db.conn
                .lock()
                .unwrap()
                .execute(
                    "INSERT INTO media_items (media_type, title, added_at)
                     VALUES ('movie', 'Old DB Movie', '2026-01-01T00:00:00Z')",
                    [],
                )
                .unwrap();
            let state = db.get_playback_state(1, 0, 0, None).unwrap();
            assert!(state.progress.is_none());
            db.save_playback_progress(1, 0, 0, 120_000, Some(3_600_000), 5)
                .unwrap();
            assert_eq!(
                db.get_playback_state(1, 0, 0, None)
                    .unwrap()
                    .resume_position_ms,
                120_000
            );
            let conn = db.conn.lock().unwrap();
            let table: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master
                     WHERE type = 'table' AND name = 'playback_progress'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(table, 1);
            let index: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master
                     WHERE type = 'index' AND name = 'idx_playback_progress_updated'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(index, 1);
        }
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{}", path.display(), suffix));
        }
    }

    #[test]
    fn subtitle_prefs_schema_is_added_to_an_existing_database() {
        let unique = format!(
            "watchflow-subtitle-prefs-schema-{}-{}.db",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap_or(0)
        );
        let path = std::env::temp_dir().join(&unique);
        {
            // Existing database from before C4.
            let db = Database::init(path.clone()).unwrap();
            db.conn
                .lock()
                .unwrap()
                .execute_batch("DROP TABLE subtitle_prefs")
                .unwrap();
        }
        {
            // Reopening adds the table again without touching existing data.
            let db = Database::init(path.clone()).unwrap();
            db.set_subtitle_delay_ms("c:\\videos\\movie.mkv", 750)
                .unwrap();
            assert_eq!(db.get_subtitle_delay_ms("c:\\videos\\movie.mkv").unwrap(), 750);
            let conn = db.conn.lock().unwrap();
            let cols: Vec<String> = conn
                .prepare("PRAGMA table_info(subtitle_prefs)")
                .unwrap()
                .query_map([], |r| r.get::<_, String>(1))
                .unwrap()
                .flatten()
                .collect();
            assert_eq!(cols, vec!["file_key", "delay_ms", "sub_track", "audio_track"]);
        }
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{}", path.display(), suffix));
        }
    }

    #[test]
    fn subtitle_delay_round_trips_is_per_playable_and_clamps() {
        let db = memory_db();
        // Nothing stored: no delay.
        assert_eq!(db.get_subtitle_delay_ms("c:\\videos\\a.mkv").unwrap(), 0);

        db.set_subtitle_delay_ms("c:\\videos\\a.mkv", 1_500).unwrap();
        db.set_subtitle_delay_ms("c:\\videos\\b.mkv", -200).unwrap();
        assert_eq!(db.get_subtitle_delay_ms("c:\\videos\\a.mkv").unwrap(), 1_500);
        assert_eq!(db.get_subtitle_delay_ms("c:\\videos\\b.mkv").unwrap(), -200);

        // Upsert replaces the value; reset keeps the row at 0.
        db.set_subtitle_delay_ms("c:\\videos\\a.mkv", 900).unwrap();
        assert_eq!(db.get_subtitle_delay_ms("c:\\videos\\a.mkv").unwrap(), 900);
        db.set_subtitle_delay_ms("c:\\videos\\a.mkv", 0).unwrap();
        assert_eq!(db.get_subtitle_delay_ms("c:\\videos\\a.mkv").unwrap(), 0);
        let rows: i64 = db
            .conn
            .lock()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM subtitle_prefs", [], |r| r.get(0))
            .unwrap();
        assert_eq!(rows, 2);

        // Values beyond ±60 s are clamped on save and on read.
        db.set_subtitle_delay_ms("c:\\videos\\a.mkv", 10_000_000).unwrap();
        assert_eq!(db.get_subtitle_delay_ms("c:\\videos\\a.mkv").unwrap(), SUBTITLE_DELAY_MAX_MS);
        db.set_subtitle_delay_ms("c:\\videos\\b.mkv", -10_000_000).unwrap();
        assert_eq!(db.get_subtitle_delay_ms("c:\\videos\\b.mkv").unwrap(), -SUBTITLE_DELAY_MAX_MS);
        db.conn
            .lock()
            .unwrap()
            .execute(
                "UPDATE subtitle_prefs SET delay_ms = 999999 WHERE file_key = 'c:\\videos\\a.mkv'",
                [],
            )
            .unwrap();
        assert_eq!(db.get_subtitle_delay_ms("c:\\videos\\a.mkv").unwrap(), SUBTITLE_DELAY_MAX_MS);
    }

    #[test]
    fn player_prefs_round_trip_and_clamp() {
        let path = temp_db_path("player-prefs.db");
        {
            let db = Database::init(path.clone()).unwrap();
            // Nothing stored: defaults (80 %, 1×, windowed).
            let defaults = db.get_player_prefs().unwrap();
            assert_eq!(defaults.volume, 80);
            assert_eq!(defaults.speed, 1.0);
            assert!(!defaults.fullscreen);

            db.set_player_prefs(&crate::models::PlayerPrefs {
                volume: 35,
                speed: 1.25,
                fullscreen: true,
            })
            .unwrap();
            let saved = db.get_player_prefs().unwrap();
            assert_eq!(saved.volume, 35);
            assert_eq!(saved.speed, 1.25);
            assert!(saved.fullscreen);

            // Out-of-range values are clamped on save and on read.
            db.set_player_prefs(&crate::models::PlayerPrefs {
                volume: 250,
                speed: 99.0,
                fullscreen: false,
            })
            .unwrap();
            let clamped = db.get_player_prefs().unwrap();
            assert_eq!(clamped.volume, 100);
            assert_eq!(clamped.speed, 4.0);
            assert!(!clamped.fullscreen);
            db.set_player_prefs(&crate::models::PlayerPrefs {
                volume: 10,
                speed: 0.01,
                fullscreen: false,
            })
            .unwrap();
            assert_eq!(db.get_player_prefs().unwrap().speed, 0.25);
            // Garbage in the table falls back to the defaults.
            db.conn
                .lock()
                .unwrap()
                .execute_batch(
                    "UPDATE settings SET value = 'garbage' WHERE key = 'player_volume';
                     UPDATE settings SET value = 'NaN' WHERE key = 'player_speed';",
                )
                .unwrap();
            let recovered = db.get_player_prefs().unwrap();
            assert_eq!(recovered.volume, 80);
            assert_eq!(recovered.speed, 1.0);
        }
        remove_db_files(&path);
    }

    #[test]
    fn track_prefs_round_trip_and_keep_delay() {
        let path = temp_db_path("track-prefs.db");
        {
        let db = Database::init(path.clone()).unwrap();
        let empty = db.get_track_prefs("c:\\videos\\a.mkv").unwrap();
        assert_eq!(empty.audio_track, None);
        assert_eq!(empty.sub_track, None);

        // A new row keeps the default delay (0) and round-trips both tracks.
        db.set_track_pref("c:\\videos\\a.mkv", "audio", Some("en||ac3"))
            .unwrap();
        db.set_track_pref("c:\\videos\\a.mkv", "sub", Some("ar||subrip"))
            .unwrap();
        let prefs = db.get_track_prefs("c:\\videos\\a.mkv").unwrap();
        assert_eq!(prefs.audio_track.as_deref(), Some("en||ac3"));
        assert_eq!(prefs.sub_track.as_deref(), Some("ar||subrip"));
        assert_eq!(db.get_subtitle_delay_ms("c:\\videos\\a.mkv").unwrap(), 0);

        // Setting a track keeps the stored subtitle delay, and setting a delay
        // keeps the stored tracks.
        db.set_subtitle_delay_ms("c:\\videos\\a.mkv", 500).unwrap();
        db.set_track_pref("c:\\videos\\a.mkv", "sub", Some("off")).unwrap();
        assert_eq!(db.get_subtitle_delay_ms("c:\\videos\\a.mkv").unwrap(), 500);
        assert_eq!(
            db.get_track_prefs("c:\\videos\\a.mkv").unwrap().sub_track.as_deref(),
            Some("off")
        );
        db.set_subtitle_delay_ms("c:\\videos\\a.mkv", 750).unwrap();
        let kept = db.get_track_prefs("c:\\videos\\a.mkv").unwrap();
        assert_eq!(kept.audio_track.as_deref(), Some("en||ac3"));
        assert_eq!(kept.sub_track.as_deref(), Some("off"));

        // Per-playable: another file has nothing stored.
        assert_eq!(db.get_track_prefs("c:\\videos\\b.mkv").unwrap().audio_track, None);

        // Whitespace/control characters are trimmed; blank clears the field.
        db.set_track_pref("c:\\videos\\a.mkv", "audio", Some("  en||ac3\u{0007} "))
            .unwrap();
        assert_eq!(
            db.get_track_prefs("c:\\videos\\a.mkv").unwrap().audio_track.as_deref(),
            Some("en||ac3")
        );
        db.set_track_pref("c:\\videos\\a.mkv", "audio", Some("   ")).unwrap();
        assert_eq!(db.get_track_prefs("c:\\videos\\a.mkv").unwrap().audio_track, None);
        assert!(db.set_track_pref("c:\\videos\\a.mkv", "video", Some("x")).is_err());
        }
        remove_db_files(&path);
    }

    #[test]
    fn screenshots_add_list_and_cascade_with_title() {
        let path = temp_db_path("screenshots.db");
        {
            let db = Database::init(path.clone()).unwrap();
            let media_id = {
                let conn = db.conn.lock().unwrap();
                conn.execute(
                    "INSERT INTO media_items (media_type, title, added_at)
                     VALUES ('movie', 'Screenshot Movie', '2026-01-01T00:00:00Z')",
                    [],
                )
                .unwrap();
                conn.last_insert_rowid()
            };

            // Untracked captures get a row but are not listed under any title.
            let untracked = db
                .add_screenshot(None, "  C:\\shots\\free.png  ", -50, None, None)
                .unwrap();
            assert_eq!(untracked.media_item_id, None);
            assert_eq!(untracked.file_path, "C:\\shots\\free.png");
            assert_eq!(untracked.position_ms, 0);
            assert_eq!(untracked.source_path, None);
            assert!(db.list_screenshots(media_id).unwrap().is_empty());

            let meta = crate::models::PlaybackMeta {
                media_item_id: Some(media_id),
                season: Some(0),
                episode: Some(0),
                file_id: Some(42),
                episode_title: Some("Pilot".to_string()),
                runtime: Some(45),
                ..Default::default()
            };
            let first = db
                .add_screenshot(
                    Some(media_id),
                    "C:\\videos\\movie - 1.png",
                    61_000,
                    Some("  C:\\videos\\movie.mkv  "),
                    Some(&meta),
                )
                .unwrap();
            let second = db
                .add_screenshot(
                    Some(media_id),
                    "C:\\videos\\movie - 2.png",
                    125_500,
                    None,
                    None,
                )
                .unwrap();
            assert_eq!(first.media_item_id, Some(media_id));
            assert_eq!(first.position_ms, 61_000);
            assert_eq!(first.source_path.as_deref(), Some("C:\\videos\\movie.mkv"));
            assert_eq!(first.season, Some(0));
            assert_eq!(first.episode, Some(0));
            assert_eq!(first.file_id, Some(42));
            assert_eq!(first.episode_title.as_deref(), Some("Pilot"));
            assert_eq!(first.runtime, Some(45));
            assert!(!first.created_at.is_empty());

            // Newest first; another title sees none of them.
            let listed = db.list_screenshots(media_id).unwrap();
            assert_eq!(listed.len(), 2);
            assert_eq!(listed[0].id, second.id);
            assert_eq!(listed[0].file_path, "C:\\videos\\movie - 2.png");
            assert_eq!(listed[0].source_path, None);
            assert_eq!(listed[1].id, first.id);
            assert_eq!(listed[1].source_path.as_deref(), Some("C:\\videos\\movie.mkv"));
            assert_eq!(listed[1].file_id, Some(42));

            // Deleting the title removes its screenshot rows (ON DELETE CASCADE).
            db.conn
                .lock()
                .unwrap()
                .execute("DELETE FROM media_items WHERE id = ?1", params![media_id])
                .unwrap();
            assert!(db.list_screenshots(media_id).unwrap().is_empty());
            assert!(db
                .add_screenshot(Some(999_999), "C:\\x.png", 0, None, None)
                .is_err());
            assert!(db.add_screenshot(None, "   ", 0, None, None).is_err());
        }
        remove_db_files(&path);
    }

    #[test]
    fn screenshots_delete_rows_by_id() {
        let path = temp_db_path("screenshots-delete.db");
        {
            let db = Database::init(path.clone()).unwrap();
            let a = db
                .add_screenshot(None, "C:\\shots\\a.png", 1000, None, None)
                .unwrap();
            let b = db
                .add_screenshot(None, "C:\\shots\\b.png", 2000, None, None)
                .unwrap();
            let c = db
                .add_screenshot(None, "C:\\shots\\c.png", 3000, None, None)
                .unwrap();
            let found = db.get_screenshots_by_ids(&[a.id, c.id, 999_999]).unwrap();
            assert_eq!(found.len(), 2);
            assert_eq!(found[0].id, a.id);
            assert_eq!(found[1].file_path, "C:\\shots\\c.png");
            assert!(db.get_screenshots_by_ids(&[]).unwrap().is_empty());
            assert_eq!(
                db.delete_screenshot_rows(&[a.id, c.id, 999_999]).unwrap(),
                2
            );
            let left = db.get_screenshots_by_ids(&[a.id, b.id, c.id]).unwrap();
            assert_eq!(left.len(), 1);
            assert_eq!(left[0].id, b.id);
            assert_eq!(db.delete_screenshot_rows(&[]).unwrap(), 0);
        }
        remove_db_files(&path);
    }

    #[test]
    fn screenshot_dir_round_trip() {
        let path = temp_db_path("screenshot-dir.db");
        {
            let db = Database::init(path.clone()).unwrap();
            assert_eq!(db.get_screenshot_dir().unwrap(), "");
            assert_eq!(
                db.set_screenshot_dir("  D:\\Shots\u{0007}  ").unwrap(),
                "D:\\Shots"
            );
            assert_eq!(db.get_screenshot_dir().unwrap(), "D:\\Shots");
            // Blank resets to the default (title folder beside the video).
            assert_eq!(db.set_screenshot_dir("   ").unwrap(), "");
            assert_eq!(db.get_screenshot_dir().unwrap(), "");
        }
        remove_db_files(&path);
    }

    #[test]
    fn mini_position_round_trip() {
        let path = temp_db_path("mini-position.db");
        {
            let db = Database::init(path.clone()).unwrap();
            assert_eq!(db.get_mini_position().unwrap(), None);
            db.set_mini_position(-1920, 140).unwrap();
            assert_eq!(db.get_mini_position().unwrap(), Some((-1920, 140)));
            db.set_mini_position(48, 900).unwrap();
            assert_eq!(db.get_mini_position().unwrap(), Some((48, 900)));
            // Out-of-range positions are ignored, keeping the last good value.
            db.set_mini_position(999_999, 0).unwrap();
            assert_eq!(db.get_mini_position().unwrap(), Some((48, 900)));
        }
        remove_db_files(&path);
    }

    #[test]
    fn subtitle_style_settings_round_trip_and_sanitize() {
        let path = temp_db_path("subtitle-style-settings.db");
        {
            let db = Database::init(path.clone()).unwrap();
            let defaults = db.get_settings().unwrap();
            assert_eq!(defaults.subtitle_font, "");
            assert_eq!(defaults.subtitle_font_size, 38);
            assert_eq!(defaults.subtitle_color, "#ffffff");
            assert_eq!(defaults.subtitle_outline_size, 1.65);
            assert_eq!(defaults.subtitle_outline_color, "#000000");
            assert_eq!(defaults.subtitle_background_color, "#000000");
            assert_eq!(defaults.subtitle_background_opacity, 69);
            assert_eq!(defaults.subtitle_position, 100);
            assert!(!defaults.subtitle_bold);
            assert!(!defaults.subtitle_italic);
            assert_eq!(defaults.subtitle_ass_override, "force");

            let mut settings = defaults.clone();
            settings.subtitle_font = "  Cairo  ".into();
            settings.subtitle_font_size = 58;
            settings.subtitle_color = "#F0a".into();
            settings.subtitle_outline_size = 3.5;
            settings.subtitle_outline_color = "#112233".into();
            settings.subtitle_background_color = "#445566".into();
            settings.subtitle_background_opacity = 40;
            settings.subtitle_position = 80;
            settings.subtitle_bold = true;
            settings.subtitle_italic = true;
            settings.subtitle_ass_override = "force".into();
            db.save_settings(&settings).unwrap();

            let saved = db.get_settings().unwrap();
            assert_eq!(saved.subtitle_font, "Cairo");
            assert_eq!(saved.subtitle_font_size, 58);
            assert_eq!(saved.subtitle_color, "#ff00aa");
            assert_eq!(saved.subtitle_outline_size, 3.5);
            assert_eq!(saved.subtitle_outline_color, "#112233");
            assert_eq!(saved.subtitle_background_color, "#445566");
            assert_eq!(saved.subtitle_background_opacity, 40);
            assert_eq!(saved.subtitle_position, 80);
            assert!(saved.subtitle_bold);
            assert!(saved.subtitle_italic);
            assert_eq!(saved.subtitle_ass_override, "force");

            // Out-of-range values are clamped on save and again on read.
            settings.subtitle_font = "A".repeat(300);
            settings.subtitle_font_size = 9999;
            settings.subtitle_color = "nope".into();
            settings.subtitle_outline_size = f64::NAN;
            settings.subtitle_background_opacity = 500;
            settings.subtitle_position = 500;
            settings.subtitle_ass_override = "weird".into();
            db.save_settings(&settings).unwrap();
            let clamped = db.get_settings().unwrap();
            assert_eq!(clamped.subtitle_font.len(), 100);
            assert_eq!(clamped.subtitle_font_size, 120);
            assert_eq!(clamped.subtitle_color, "#ffffff");
            assert_eq!(clamped.subtitle_outline_size, 1.65);
            assert_eq!(clamped.subtitle_background_opacity, 100);
            assert_eq!(clamped.subtitle_position, 100);
            assert_eq!(clamped.subtitle_ass_override, "force");
        }
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{}", path.display(), suffix));
        }
    }

    #[test]
    fn player_shortcut_settings_round_trip_and_sanitize() {
        let path = temp_db_path("player-shortcut-settings.db");
        {
            let db = Database::init(path.clone()).unwrap();
            let defaults = db.get_settings().unwrap();
            assert!(defaults.player_shortcuts.is_empty());

            let mut settings = defaults.clone();
            settings.player_shortcuts.insert("play-pause".into(), "KeyK".into());
            settings.player_shortcuts.insert("cycle-subtitles".into(), "KeyX".into());
            db.save_settings(&settings).unwrap();

            let saved = db.get_settings().unwrap();
            assert_eq!(saved.player_shortcuts.len(), 2);
            assert_eq!(saved.player_shortcuts.get("play-pause").map(String::as_str), Some("KeyK"));
            assert_eq!(
                saved.player_shortcuts.get("cycle-subtitles").map(String::as_str),
                Some("KeyX")
            );

            // Unknown actions, empty/control bindings, long bindings and
            // duplicate bindings are cleaned up on save.
            let mut dirty = defaults.clone();
            dirty.player_shortcuts.insert("not-an-action".into(), "KeyZ".into());
            dirty.player_shortcuts.insert("play-pause".into(), "   ".into());
            dirty.player_shortcuts.insert("seek-back-5".into(), "  Alt+ArrowLeft\u{0007} ".into());
            dirty.player_shortcuts.insert("seek-forward-5".into(), "ALT+ArrowLeft".into());
            dirty.player_shortcuts.insert("toggle-mute".into(), "Key".repeat(80));
            dirty.player_shortcuts.insert("stop".into(), "End".into());
            db.save_settings(&dirty).unwrap();

            let clean = db.get_settings().unwrap();
            assert!(!clean.player_shortcuts.contains_key("not-an-action"));
            assert!(!clean.player_shortcuts.contains_key("play-pause"));
            assert_eq!(
                clean.player_shortcuts.get("seek-back-5").map(String::as_str),
                Some("Alt+ArrowLeft")
            );
            // "ALT+ArrowLeft" collides with seek-back-5 (case-insensitive) and is dropped.
            assert!(!clean.player_shortcuts.contains_key("seek-forward-5"));
            // Over-long bindings are capped, never rejected outright.
            assert_eq!(
                clean.player_shortcuts.get("toggle-mute").map(String::len),
                Some(48)
            );
            assert_eq!(clean.player_shortcuts.get("stop").map(String::as_str), Some("End"));

            // A corrupt stored value reads as "no overrides".
            db.conn
                .lock()
                .unwrap()
                .execute(
                    "UPDATE settings SET value = 'not json' WHERE key = 'player_shortcuts'",
                    [],
                )
                .unwrap();
            assert!(db.get_settings().unwrap().player_shortcuts.is_empty());
        }
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{}", path.display(), suffix));
        }
    }

    #[test]
    fn player_mouse_settings_round_trip_and_sanitize() {
        let path = temp_db_path("player-mouse-settings.db");
        {
            let db = Database::init(path.clone()).unwrap();
            let defaults = db.get_settings().unwrap();
            // E1: the mapping is always stored complete, with the defaults.
            assert_eq!(defaults.player_mouse_buttons.len(), 8);
            assert_eq!(
                defaults.player_mouse_buttons.get("left").map(String::as_str),
                Some("play-pause")
            );
            assert_eq!(
                defaults.player_mouse_buttons.get("double").map(String::as_str),
                Some("toggle-fullscreen")
            );
            assert_eq!(
                defaults.player_mouse_buttons.get("right").map(String::as_str),
                Some("playback-panel")
            );
            assert_eq!(
                defaults.player_mouse_buttons.get("wheel-up").map(String::as_str),
                Some("volume-up")
            );
            assert_eq!(
                defaults.player_mouse_buttons.get("wheel-down").map(String::as_str),
                Some("volume-down")
            );

            let mut settings = defaults.clone();
            settings.player_mouse_buttons.insert("left".into(), "volume-up".into());
            settings.player_mouse_buttons.insert("back".into(), "next-episode".into());
            settings.player_mouse_buttons.insert("side".into(), "stop".into());
            settings.player_mouse_buttons.insert("wheel-down".into(), "not-an-action".into());
            settings.player_mouse_buttons.remove("forward");
            db.save_settings(&settings).unwrap();

            let saved = db.get_settings().unwrap();
            assert_eq!(saved.player_mouse_buttons.len(), 8);
            assert_eq!(
                saved.player_mouse_buttons.get("left").map(String::as_str),
                Some("volume-up")
            );
            assert_eq!(
                saved.player_mouse_buttons.get("back").map(String::as_str),
                Some("next-episode")
            );
            // Unknown gesture dropped; invalid action and missing gesture fall
            // back to their defaults.
            assert!(!saved.player_mouse_buttons.contains_key("side"));
            assert_eq!(
                saved.player_mouse_buttons.get("wheel-down").map(String::as_str),
                Some("volume-down")
            );
            assert_eq!(
                saved.player_mouse_buttons.get("forward").map(String::as_str),
                Some("nothing")
            );

            // A corrupt stored value still reads as the full default mapping.
            db.conn
                .lock()
                .unwrap()
                .execute(
                    "UPDATE settings SET value = 'not json' WHERE key = 'player_mouse_buttons'",
                    [],
                )
                .unwrap();
            let recovered = db.get_settings().unwrap();
            assert_eq!(recovered.player_mouse_buttons.len(), 8);
            assert_eq!(
                recovered.player_mouse_buttons.get("left").map(String::as_str),
                Some("play-pause")
            );
        }
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{}", path.display(), suffix));
        }
    }

    fn temp_db_path(tag: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!(
            "watchflow-test-{}-{}-{}.db",
            tag,
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ))
    }

    fn remove_db_files(path: &std::path::Path) {
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{}", path.display(), suffix));
        }
    }

    fn test_show_db(tag: &str) -> (Database, std::path::PathBuf) {
        let path = temp_db_path(tag);
        let db = Database::init(path.clone()).unwrap();
        {
            let conn = db.conn.lock().unwrap();
            conn.execute(
                "INSERT INTO media_items (media_type, title, added_at)
                 VALUES ('tv', 'Test Show', '2026-01-01T00:00:00Z')",
                [],
            )
            .unwrap();
            conn.execute_batch(
                "INSERT INTO media_files (media_item_id, file_path, file_name, season, episode, added_at)
                 VALUES (1, 'C:/shows/s01e01.mkv', 's01e01.mkv', 1, 1, '2026-01-01T00:00:00Z'),
                        (1, 'C:/shows/s01e02.mkv', 's01e02.mkv', 1, 2, '2026-01-01T00:00:00Z');",
            )
            .unwrap();
        }
        (db, path)
    }

    fn query_i64(db: &Database, sql: &str) -> i64 {
        db.conn
            .lock()
            .unwrap()
            .query_row(sql, [], |r| r.get(0))
            .unwrap()
    }

    fn query_string(db: &Database, sql: &str) -> String {
        db.conn
            .lock()
            .unwrap()
            .query_row(sql, [], |r| r.get(0))
            .unwrap()
    }

    #[test]
    fn mark_episode_watched_is_idempotent_and_clears_only_its_bookmark() {
        let (db, path) = test_show_db("mark");
        // Paused episode 1 (next to watch) and paused episode 2.
        db.save_playback_progress(1, 1, 1, 300_000, Some(2_520_000), 5)
            .unwrap();
        db.save_playback_progress(1, 1, 2, 400_000, Some(2_520_000), 5)
            .unwrap();

        assert!(db
            .mark_episode_watched(1, 1, 1, Some("Pilot"), Some(42))
            .unwrap());
        let watched = db.get_watched_episodes(1).unwrap();
        assert_eq!(watched.len(), 1);
        assert_eq!(
            (watched[0].season_number, watched[0].episode_number),
            (1, 1)
        );
        assert_eq!(watched[0].episode_title.as_deref(), Some("Pilot"));
        assert_eq!(watched[0].runtime, Some(42));
        let first_watched_at = watched[0].watched_at.clone();

        // Episode 1's bookmark is cleared; episode 2's stays.
        assert!(db
            .get_playback_state(1, 1, 1, None)
            .unwrap()
            .progress
            .is_none());
        assert!(db
            .get_playback_state(1, 1, 2, None)
            .unwrap()
            .progress
            .is_some());

        assert_eq!(
            query_i64(&db, "SELECT watched FROM media_files WHERE id = 1"),
            1
        );
        assert_eq!(
            query_i64(&db, "SELECT watched FROM media_files WHERE id = 2"),
            0
        );
        assert_eq!(
            query_i64(
                &db,
                "SELECT last_watched_season FROM media_items WHERE id = 1"
            ),
            1
        );
        assert_eq!(
            query_i64(
                &db,
                "SELECT last_watched_episode FROM media_items WHERE id = 1"
            ),
            1
        );
        assert_eq!(
            query_string(&db, "SELECT track_status FROM media_items WHERE id = 1"),
            "in_progress"
        );

        // A paused rewatch on the already-ticked episode, then tick again: the
        // second call is a no-op (newly_watched = false, watched_at unchanged,
        // the paused rewatch bookmark is not cleared).
        db.save_playback_progress(1, 1, 1, 120_000, Some(2_520_000), 5)
            .unwrap();
        assert!(!db
            .mark_episode_watched(1, 1, 1, Some("Pilot again"), Some(50))
            .unwrap());
        let watched = db.get_watched_episodes(1).unwrap();
        assert_eq!(watched.len(), 1);
        assert_eq!(watched[0].watched_at, first_watched_at);
        assert_eq!(watched[0].episode_title.as_deref(), Some("Pilot"));
        assert_eq!(watched[0].runtime, Some(42));
        assert!(db
            .get_playback_state(1, 1, 1, None)
            .unwrap()
            .progress
            .is_some());

        // Ticking the last remaining episode completes the show; its bookmark
        // is cleared as well.
        assert!(db
            .mark_episode_watched(1, 1, 2, Some("Second"), Some(44))
            .unwrap());
        assert_eq!(
            query_string(&db, "SELECT track_status FROM media_items WHERE id = 1"),
            "completed"
        );
        assert!(db
            .get_playback_state(1, 1, 2, None)
            .unwrap()
            .progress
            .is_none());

        // Unmark removes the tick, clears media_files.watched and recomputes
        // (Completed -> Active); bookmarks are left alone.
        db.unmark_episode_watched(1, 1, 2).unwrap();
        let watched = db.get_watched_episodes(1).unwrap();
        assert_eq!(watched.len(), 1);
        assert_eq!(
            (watched[0].season_number, watched[0].episode_number),
            (1, 1)
        );
        assert_eq!(
            query_string(&db, "SELECT track_status FROM media_items WHERE id = 1"),
            "in_progress"
        );
        assert_eq!(
            query_i64(&db, "SELECT watched FROM media_files WHERE id = 2"),
            0
        );
        assert!(db
            .get_playback_state(1, 1, 1, None)
            .unwrap()
            .progress
            .is_some());

        // Unmarking something that is not ticked is a harmless no-op, and the
        // bookmark on the unticked episode survives.
        db.unmark_episode_watched(1, 1, 2).unwrap();
        db.unmark_episode_watched(1, 1, 1).unwrap();
        assert!(db.get_watched_episodes(1).unwrap().is_empty());
        assert_eq!(
            query_string(&db, "SELECT track_status FROM media_items WHERE id = 1"),
            "none"
        );
        assert_eq!(
            query_i64(&db, "SELECT watched FROM media_files WHERE id = 1"),
            0
        );
        assert!(db
            .get_playback_state(1, 1, 1, None)
            .unwrap()
            .progress
            .is_some());

        drop(db);
        remove_db_files(&path);
    }

    // --- B3: status transitions, backfill, clear and undo (plan §1.2.1) ---

    fn seed(season: i32, episode: i32, title: &str, runtime: i32) -> EpisodeSeed {
        EpisodeSeed {
            season_number: season,
            episode_number: episode,
            episode_title: Some(title.to_string()),
            runtime: Some(runtime),
        }
    }

    fn ep_ref(episode: i32, title: &str, runtime: i32) -> EpisodeRefInput {
        EpisodeRefInput {
            episode_number: episode,
            episode_title: Some(title.to_string()),
            runtime: Some(runtime),
        }
    }

    fn show_seeds() -> Vec<EpisodeSeed> {
        vec![
            seed(1, 1, "One", 40),
            seed(1, 2, "Two", 42),
            seed(1, 3, "Three", 44),
            seed(2, 1, "Four", 45),
        ]
    }

    fn watched_pairs(db: &Database, media_id: i64) -> Vec<(i32, i32)> {
        let mut v: Vec<(i32, i32)> = db
            .get_watched_episodes(media_id)
            .unwrap()
            .into_iter()
            .map(|e| (e.season_number, e.episode_number))
            .collect();
        v.sort();
        v
    }

    fn bookmark(db: &Database, media_id: i64, season: i32, episode: i32) -> Option<PlaybackProgress> {
        db.get_playback_state(media_id, season, episode, None)
            .unwrap()
            .progress
    }

    /// (track_status, want_to_watch, planned_priority, completed_at,
    ///  last_watched_at, last_watched_season, last_watched_episode, tier)
    #[allow(clippy::type_complexity)]
    fn item_row(
        db: &Database,
        media_id: i64,
    ) -> (
        String,
        i64,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<i32>,
        Option<i32>,
        Option<String>,
    ) {
        db.conn
            .lock()
            .unwrap()
            .query_row(
                "SELECT track_status, want_to_watch, planned_priority, completed_at,
                        last_watched_at, last_watched_season, last_watched_episode, tier
                 FROM media_items WHERE id = ?1",
                params![media_id],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                        r.get(7)?,
                    ))
                },
            )
            .unwrap()
    }

    /// (id, watched, last_watched_at) for each file of a title, ordered by id.
    fn file_rows(db: &Database, media_id: i64) -> Vec<(i64, i64, Option<String>)> {
        let conn = db.conn.lock().unwrap();
        let mut stmt = conn
            .prepare(
                "SELECT id, watched, last_watched_at FROM media_files
                 WHERE media_item_id = ?1 ORDER BY id",
            )
            .unwrap();
        let rows = stmt
            .query_map(params![media_id], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        rows
    }

    fn test_movie_db(tag: &str) -> (Database, std::path::PathBuf) {
        let path = temp_db_path(tag);
        let db = Database::init(path.clone()).unwrap();
        {
            let conn = db.conn.lock().unwrap();
            conn.execute(
                "INSERT INTO media_items (media_type, title, added_at)
                 VALUES ('movie', 'Test Movie', '2026-01-01T00:00:00Z')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO media_files (media_item_id, file_path, file_name, added_at)
                 VALUES (1, 'C:/movies/movie.mp4', 'movie.mp4', '2026-01-01T00:00:00Z')",
                [],
            )
            .unwrap();
        }
        (db, path)
    }

    fn entry_input(status: Option<&str>, tier: Option<&str>, body: Option<&str>) -> SaveEntryInput {
        SaveEntryInput {
            entry_id: None,
            media_item_id: 1,
            status: status.map(str::to_string),
            logged_date: Some("2026-12-22".to_string()),
            date_precision: None,
            is_rewatch: None,
            tier: tier.map(str::to_string),
            body: body.map(str::to_string),
            is_review: None,
            has_spoilers: None,
        }
    }

    #[test]
    fn user_completed_backfills_tv_episodes_and_undo_restores_previous_state() {
        let (db, path) = test_show_db("b3_backfill");
        let seeds = show_seeds();

        // S1E1 already ticked (Active), with a paused rewatch on S1E1 and a
        // paused first watch on S1E2.
        assert!(db
            .mark_episode_watched(1, 1, 1, Some("One"), Some(40))
            .unwrap());
        db.save_playback_progress(1, 1, 1, 120_000, Some(2_400_000), 7)
            .unwrap();
        db.save_playback_progress(1, 1, 2, 600_000, Some(2_520_000), 12)
            .unwrap();

        let first_watched_at = db.get_watched_episodes(1).unwrap()[0].watched_at.clone();
        let item_before = item_row(&db, 1);
        let files_before = file_rows(&db, 1);
        let ep1_bookmark_before = bookmark(&db, 1, 1, 1).unwrap();
        let ep2_bookmark_before = bookmark(&db, 1, 1, 2).unwrap();
        assert_eq!(item_before.0, "in_progress");

        let outcome = db.complete_title_manually(1, None, None, &seeds).unwrap();
        assert_eq!(outcome.previous_status, "in_progress");
        assert_eq!(outcome.status, "completed");
        assert!(outcome.can_undo);
        assert_eq!(
            outcome.added_episodes,
            vec![
                AddedEpisode {
                    season_number: 1,
                    episode_number: 2,
                },
                AddedEpisode {
                    season_number: 1,
                    episode_number: 3,
                },
                AddedEpisode {
                    season_number: 2,
                    episode_number: 1,
                },
            ]
        );

        // Every missing episode is ticked; the existing tick is untouched.
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1), (1, 2), (1, 3), (2, 1)]);
        let watched = db.get_watched_episodes(1).unwrap();
        let ep1 = watched
            .iter()
            .find(|e| (e.season_number, e.episode_number) == (1, 1))
            .unwrap();
        assert_eq!(ep1.watched_at, first_watched_at);
        assert_eq!(ep1.episode_title.as_deref(), Some("One"));
        assert_eq!(ep1.runtime, Some(40));
        let ep2 = watched
            .iter()
            .find(|e| (e.season_number, e.episode_number) == (1, 2))
            .unwrap();
        assert_eq!(ep2.episode_title.as_deref(), Some("Two"));
        assert_eq!(ep2.runtime, Some(42));

        // Files become watched; the last watched pair is the highest added one.
        assert_eq!(
            file_rows(&db, 1)
                .iter()
                .map(|(_, w, _)| *w)
                .collect::<Vec<_>>(),
            vec![1, 1]
        );
        let item_after = item_row(&db, 1);
        assert_eq!(item_after.0, "completed");
        assert_eq!(item_after.1, 0); // want_to_watch
        assert!(item_after.3.is_some()); // completed_at
        assert_eq!((item_after.5, item_after.6), (Some(2), Some(1)));

        // The just-ticked episode's bookmark is cleared; the rewatch bookmark
        // on the already-ticked episode stays.
        assert!(bookmark(&db, 1, 1, 2).is_none());
        assert_eq!(bookmark(&db, 1, 1, 1).unwrap().position_ms, 120_000);

        // Undo restores the exact previous title row, files, ticks and the
        // cleared bookmark.
        db.undo_manual_completion(1).unwrap();
        assert_eq!(item_row(&db, 1), item_before);
        assert_eq!(file_rows(&db, 1), files_before);
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1)]);
        let watched = db.get_watched_episodes(1).unwrap();
        assert_eq!(watched[0].watched_at, first_watched_at);
        assert_eq!(watched[0].episode_title.as_deref(), Some("One"));
        let restored = bookmark(&db, 1, 1, 2).unwrap();
        assert_eq!(restored.position_ms, ep2_bookmark_before.position_ms);
        assert_eq!(restored.duration_ms, ep2_bookmark_before.duration_ms);
        assert_eq!(restored.watch_seconds, ep2_bookmark_before.watch_seconds);
        assert_eq!(restored.finished_at, ep2_bookmark_before.finished_at);
        let kept = bookmark(&db, 1, 1, 1).unwrap();
        assert_eq!(kept.position_ms, ep1_bookmark_before.position_ms);
        assert_eq!(kept.duration_ms, ep1_bookmark_before.duration_ms);
        assert_eq!(kept.watch_seconds, ep1_bookmark_before.watch_seconds);

        // A second Undo is a harmless no-op.
        db.undo_manual_completion(1).unwrap();
        assert_eq!(item_row(&db, 1), item_before);

        drop(db);
        remove_db_files(&path);
    }

    #[test]
    fn active_on_hold_and_dropped_leave_ticks_files_and_bookmarks_alone() {
        let (db, path) = test_show_db("b3_unchanged");
        let seeds = show_seeds();
        db.mark_episode_watched(1, 1, 1, Some("One"), Some(40))
            .unwrap();
        db.save_playback_progress(1, 1, 1, 120_000, Some(2_400_000), 7)
            .unwrap();
        db.save_playback_progress(1, 1, 2, 600_000, Some(2_520_000), 12)
            .unwrap();
        let files_before = file_rows(&db, 1);

        for status in ["in_progress", "on_hold", "dropped"] {
            let outcome = db.set_media_status(1, status, None, None, &seeds).unwrap();
            assert_eq!(outcome.status, status);
            assert!(!outcome.can_undo);
            assert!(outcome.added_episodes.is_empty());
            assert_eq!(item_row(&db, 1).0, status);
            assert_eq!(watched_pairs(&db, 1), vec![(1, 1)]);
            assert_eq!(file_rows(&db, 1), files_before);
            assert_eq!(bookmark(&db, 1, 1, 1).unwrap().position_ms, 120_000);
            assert_eq!(bookmark(&db, 1, 1, 2).unwrap().position_ms, 600_000);
        }
        // No undo snapshot: Undo is a no-op and on_hold/dropped stay.
        db.undo_manual_completion(1).unwrap();
        assert_eq!(item_row(&db, 1).0, "dropped");

        drop(db);
        remove_db_files(&path);
    }

    #[test]
    fn untracked_and_planned_clear_tv_ticks_and_files_but_keep_bookmarks() {
        let (db, path) = test_show_db("b3_clear");
        // Complete the show by ticking both episodes (recompute -> Completed),
        // then add paused rewatch bookmarks on both.
        db.mark_episode_watched(1, 1, 1, Some("One"), Some(40))
            .unwrap();
        db.mark_episode_watched(1, 1, 2, Some("Two"), Some(42))
            .unwrap();
        assert_eq!(item_row(&db, 1).0, "completed");
        db.save_playback_progress(1, 1, 1, 100_000, Some(2_400_000), 3)
            .unwrap();
        db.save_playback_progress(1, 1, 2, 200_000, Some(2_520_000), 4)
            .unwrap();

        // Planned clears ticks, last watched season/episode and file flags;
        // bookmarks stay.
        let outcome = db.set_media_status(1, "planned", None, None, &[]).unwrap();
        assert_eq!(outcome.previous_status, "completed");
        assert_eq!(outcome.status, "planned");
        assert!(!outcome.can_undo);
        assert!(watched_pairs(&db, 1).is_empty());
        let item = item_row(&db, 1);
        assert_eq!(item.0, "planned");
        assert_eq!(item.1, 1); // want_to_watch
        assert_eq!((item.5, item.6), (None, None));
        assert!(item.4.is_none()); // last_watched_at cleared
        assert_eq!(
            file_rows(&db, 1)
                .iter()
                .map(|(_, w, t)| (*w, t.is_none()))
                .collect::<Vec<_>>(),
            vec![(0, true), (0, true)]
        );
        assert_eq!(bookmark(&db, 1, 1, 1).unwrap().position_ms, 100_000);
        assert_eq!(bookmark(&db, 1, 1, 2).unwrap().position_ms, 200_000);

        // Ticking again clears only the ticked episode's own bookmark.
        db.mark_episode_watched(1, 1, 1, Some("One"), Some(40))
            .unwrap();
        assert_eq!(item_row(&db, 1).0, "in_progress");
        assert!(bookmark(&db, 1, 1, 1).is_none());
        assert_eq!(bookmark(&db, 1, 1, 2).unwrap().position_ms, 200_000);

        // Untracked clears ticks, file flags and the last watched pair;
        // bookmarks of the unticked episodes stay as they are.
        let outcome = db.set_media_status(1, "none", None, None, &[]).unwrap();
        assert_eq!(outcome.status, "none");
        assert!(watched_pairs(&db, 1).is_empty());
        let item = item_row(&db, 1);
        assert_eq!(item.0, "none");
        // want_to_watch keeps its previous value when not overridden (the
        // planned flag from the earlier Planned transition).
        assert_eq!(item.1, 1);
        assert_eq!((item.5, item.6), (None, None));
        assert_eq!(
            file_rows(&db, 1)
                .iter()
                .map(|(_, w, _)| *w)
                .collect::<Vec<_>>(),
            vec![0, 0]
        );
        assert!(bookmark(&db, 1, 1, 1).is_none());
        assert_eq!(bookmark(&db, 1, 1, 2).unwrap().position_ms, 200_000);

        drop(db);
        remove_db_files(&path);
    }

    #[test]
    fn completed_by_recompute_keeps_existing_ticks_and_rewatch_bookmarks() {
        let (db, path) = test_show_db("b3_recompute");
        db.mark_episode_watched(1, 1, 1, Some("One"), Some(40))
            .unwrap();
        // Rewatch of the already-ticked S1E1 paused mid-way.
        db.save_playback_progress(1, 1, 1, 90_000, Some(2_400_000), 4)
            .unwrap();
        // Final unticked episode finishes via the normal tick path.
        db.mark_episode_watched(1, 1, 2, Some("Two"), Some(42))
            .unwrap();
        let item = item_row(&db, 1);
        assert_eq!(item.0, "completed");
        assert_eq!(item.1, 0);
        assert!(item.3.is_some());
        // Recompute ticked nothing extra and left the rewatch bookmark alone.
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1), (1, 2)]);
        assert_eq!(bookmark(&db, 1, 1, 1).unwrap().position_ms, 90_000);

        drop(db);
        remove_db_files(&path);
    }

    #[test]
    fn save_entry_completed_ticks_episodes_and_undo_restores_previous_state() {
        let (db, path) = test_show_db("b3_entry");
        let seeds = show_seeds();
        db.mark_episode_watched(1, 1, 1, Some("One"), Some(40))
            .unwrap();
        db.save_playback_progress(1, 1, 2, 300_000, Some(2_520_000), 9)
            .unwrap();
        let item_before = item_row(&db, 1);

        let input = entry_input(Some("completed"), Some("loved"), None);
        let result = db.save_entry(&input, &seeds).unwrap();
        assert!(result.entry_id > 0);
        assert_eq!(result.outcome.previous_status, "in_progress");
        assert_eq!(result.outcome.status, "completed");
        assert!(result.outcome.can_undo);
        assert_eq!(result.outcome.added_episodes.len(), 3);
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1), (1, 2), (1, 3), (2, 1)]);
        let item_after = item_row(&db, 1);
        assert_eq!(item_after.0, "completed");
        assert_eq!(item_after.7.as_deref(), Some("loved"));
        assert!(bookmark(&db, 1, 1, 2).is_none());
        assert_eq!(
            file_rows(&db, 1)
                .iter()
                .map(|(_, w, _)| *w)
                .collect::<Vec<_>>(),
            vec![1, 1]
        );
        let entry_status: String = db
            .conn
            .lock()
            .unwrap()
            .query_row(
                "SELECT status FROM entries WHERE id = ?1",
                params![result.entry_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(entry_status, "completed");

        // Undo restores the exact previous state (tier included) and the
        // cleared bookmark.
        db.undo_manual_completion(1).unwrap();
        assert_eq!(item_row(&db, 1), item_before);
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1)]);
        assert_eq!(bookmark(&db, 1, 1, 2).unwrap().position_ms, 300_000);
        assert_eq!(
            file_rows(&db, 1)
                .iter()
                .map(|(_, w, _)| *w)
                .collect::<Vec<_>>(),
            vec![1, 0]
        );

        drop(db);
        remove_db_files(&path);
    }

    #[test]
    fn save_entry_without_status_changes_nothing_and_tier_on_untracked_completes() {
        let (db, path) = test_show_db("b3_entry_plain");
        let seeds = show_seeds();
        db.mark_episode_watched(1, 1, 1, Some("One"), Some(40))
            .unwrap();
        db.save_playback_progress(1, 1, 2, 300_000, Some(2_520_000), 9)
            .unwrap();
        let item_before = item_row(&db, 1);
        let files_before = file_rows(&db, 1);

        // A plain diary log changes nothing about the title.
        let result = db
            .save_entry(&entry_input(None, None, Some("Just a note.")), &seeds)
            .unwrap();
        assert!(result.entry_id > 0);
        assert_eq!(result.outcome.previous_status, "in_progress");
        assert_eq!(result.outcome.status, "in_progress");
        assert!(result.outcome.added_episodes.is_empty());
        assert!(!result.outcome.can_undo);
        assert_eq!(item_row(&db, 1), item_before);
        assert_eq!(file_rows(&db, 1), files_before);
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1)]);
        assert_eq!(bookmark(&db, 1, 1, 2).unwrap().position_ms, 300_000);

        // Status "none" with a tier implies Completed on an in-progress show:
        // the remaining episodes tick, the bookmark on the newly ticked episode
        // is cleared and Undo restores the in-progress state (tier included).
        let result = db
            .save_entry(&entry_input(Some("none"), Some("liked"), None), &seeds)
            .unwrap();
        assert_eq!(result.outcome.previous_status, "in_progress");
        assert_eq!(result.outcome.status, "completed");
        assert!(result.outcome.can_undo);
        assert_eq!(result.outcome.added_episodes.len(), 3);
        let item = item_row(&db, 1);
        assert_eq!(item.0, "completed");
        assert_eq!(item.7.as_deref(), Some("liked"));
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1), (1, 2), (1, 3), (2, 1)]);
        assert!(bookmark(&db, 1, 1, 2).is_none());
        db.undo_manual_completion(1).unwrap();
        assert_eq!(item_row(&db, 1), item_before);
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1)]);
        assert_eq!(bookmark(&db, 1, 1, 2).unwrap().position_ms, 300_000);

        // An explicit non-Completed status in the entry still wins over the tier.
        let result = db
            .save_entry(&entry_input(Some("on_hold"), Some("loved"), None), &seeds)
            .unwrap();
        assert_eq!(result.outcome.previous_status, "in_progress");
        assert_eq!(result.outcome.status, "on_hold");
        assert!(!result.outcome.can_undo);
        assert!(result.outcome.added_episodes.is_empty());
        let item = item_row(&db, 1);
        assert_eq!(item.0, "on_hold");
        assert_eq!(item.7.as_deref(), Some("loved"));
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1)]);

        // Untracked show: a tier with no status implies Completed for a TV
        // show and goes through the same backfill + Undo path.
        drop(db);
        remove_db_files(&path);

        let (db, path) = test_show_db("b3_entry_implicit");
        let result = db
            .save_entry(&entry_input(None, Some("loved"), None), &seeds)
            .unwrap();
        assert_eq!(result.outcome.previous_status, "none");
        assert_eq!(result.outcome.status, "completed");
        assert!(result.outcome.can_undo);
        assert_eq!(result.outcome.added_episodes.len(), 4);
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1), (1, 2), (1, 3), (2, 1)]);
        let item = item_row(&db, 1);
        assert_eq!(item.0, "completed");
        assert_eq!(item.7.as_deref(), Some("loved"));
        assert_eq!(
            file_rows(&db, 1)
                .iter()
                .map(|(_, w, _)| *w)
                .collect::<Vec<_>>(),
            vec![1, 1]
        );
        db.undo_manual_completion(1).unwrap();
        let item = item_row(&db, 1);
        assert_eq!(item.0, "none");
        assert_eq!(item.7, None);
        assert!(watched_pairs(&db, 1).is_empty());
        assert_eq!(
            file_rows(&db, 1)
                .iter()
                .map(|(_, w, _)| *w)
                .collect::<Vec<_>>(),
            vec![0, 0]
        );

        drop(db);
        remove_db_files(&path);
    }

    #[test]
    fn set_media_tier_implies_completed_and_clearing_or_rating_completed_only_changes_tier() {
        let (db, path) = test_show_db("tier_complete");
        let seeds = show_seeds();

        // In-progress show (planned priority still set) rated Loved: Completed,
        // want-to-watch and priority cleared, every episode ticked, files
        // watched, Undo offered.
        db.set_media_status(1, "planned", None, Some("high"), &[])
            .unwrap();
        db.mark_episode_watched(1, 1, 1, Some("One"), Some(40))
            .unwrap();
        db.save_playback_progress(1, 1, 2, 300_000, Some(2_520_000), 9)
            .unwrap();
        let item_before = item_row(&db, 1);
        assert_eq!(item_before.0, "in_progress");
        assert_eq!(item_before.1, 1);
        assert_eq!(item_before.2.as_deref(), Some("high"));

        let outcome = db.set_media_tier(1, Some("loved"), &seeds).unwrap();
        assert_eq!(outcome.previous_status, "in_progress");
        assert_eq!(outcome.status, "completed");
        assert!(outcome.can_undo);
        assert_eq!(outcome.added_episodes.len(), 3);
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1), (1, 2), (1, 3), (2, 1)]);
        let item = item_row(&db, 1);
        assert_eq!(item.0, "completed");
        assert_eq!(item.1, 0);
        assert_eq!(item.2, None);
        assert!(item.3.is_some());
        assert_eq!(item.7.as_deref(), Some("loved"));
        assert!(bookmark(&db, 1, 1, 2).is_none());
        assert_eq!(
            file_rows(&db, 1)
                .iter()
                .map(|(_, w, _)| *w)
                .collect::<Vec<_>>(),
            vec![1, 1]
        );

        // Undo restores the in-progress show, priority, previous tier, ticks
        // and bookmark.
        db.undo_manual_completion(1).unwrap();
        assert_eq!(item_row(&db, 1), item_before);
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1)]);
        assert_eq!(bookmark(&db, 1, 1, 2).unwrap().position_ms, 300_000);

        // Rating again completes; explicitly setting another status afterward
        // sticks and keeps the tier.
        db.set_media_tier(1, Some("liked"), &seeds).unwrap();
        db.set_media_status(1, "on_hold", None, None, &[])
            .unwrap();
        let item = item_row(&db, 1);
        assert_eq!(item.0, "on_hold");
        assert_eq!(item.7.as_deref(), Some("liked"));
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1), (1, 2), (1, 3), (2, 1)]);

        // Clearing the tier never touches status, ticks or files.
        let outcome = db.set_media_tier(1, None, &[]).unwrap();
        assert_eq!(outcome.previous_status, "on_hold");
        assert_eq!(outcome.status, "on_hold");
        assert!(!outcome.can_undo);
        let item = item_row(&db, 1);
        assert_eq!(item.0, "on_hold");
        assert_eq!(item.7, None);
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1), (1, 2), (1, 3), (2, 1)]);

        // Rating an On Hold show whose episodes are all ticked still marks it
        // Completed, with nothing new to tick and nothing to undo.
        let outcome = db.set_media_tier(1, Some("favorite"), &seeds).unwrap();
        assert_eq!(outcome.previous_status, "on_hold");
        assert_eq!(outcome.status, "completed");
        assert!(outcome.added_episodes.is_empty());
        assert!(!outcome.can_undo);

        // Rating an already-Completed title only changes the tier.
        let before = item_row(&db, 1);
        let watched_before = watched_pairs(&db, 1);
        let outcome = db.set_media_tier(1, Some("mixed"), &seeds).unwrap();
        assert_eq!(outcome.previous_status, "completed");
        assert_eq!(outcome.status, "completed");
        assert!(outcome.added_episodes.is_empty());
        assert!(!outcome.can_undo);
        let after = item_row(&db, 1);
        assert_eq!(after.0, "completed");
        assert_eq!(after.7.as_deref(), Some("mixed"));
        assert_eq!(after.3, before.3);
        assert_eq!(after.4, before.4);
        assert_eq!(watched_pairs(&db, 1), watched_before);

        // Clearing the tier on a Completed title keeps it Completed.
        let outcome = db.set_media_tier(1, None, &[]).unwrap();
        assert_eq!(outcome.status, "completed");
        assert!(!outcome.can_undo);
        let after = item_row(&db, 1);
        assert_eq!(after.0, "completed");
        assert_eq!(after.7, None);

        // Invalid tier is rejected.
        assert!(db.set_media_tier(1, Some("bogus"), &[]).is_err());

        drop(db);
        remove_db_files(&path);

        // Movie: rating a planned movie marks it Completed and watches its file.
        let (db, path) = test_movie_db("tier_movie");
        db.set_media_status(1, "planned", None, None, &[]).unwrap();
        let outcome = db.set_media_tier(1, Some("liked"), &[]).unwrap();
        assert_eq!(outcome.previous_status, "planned");
        assert_eq!(outcome.status, "completed");
        assert!(!outcome.can_undo);
        let item = item_row(&db, 1);
        assert_eq!(item.0, "completed");
        assert_eq!(item.7.as_deref(), Some("liked"));
        assert_eq!(
            file_rows(&db, 1)
                .iter()
                .map(|(_, w, _)| *w)
                .collect::<Vec<_>>(),
            vec![1]
        );
        drop(db);
        remove_db_files(&path);
    }

    #[test]
    fn manual_ticks_clear_only_newly_ticked_bookmarks() {
        // Mark season: ticking a season clears only the bookmarks of the
        // episodes it newly ticks.
        let (db, path) = test_show_db("b3_season");
        db.mark_episode_watched(1, 1, 1, Some("One"), Some(40))
            .unwrap();
        db.save_playback_progress(1, 1, 1, 120_000, Some(2_400_000), 7)
            .unwrap();
        db.save_playback_progress(1, 1, 2, 600_000, Some(2_520_000), 12)
            .unwrap();
        db.mark_season_watched(
            1,
            1,
            &[ep_ref(1, "One", 40), ep_ref(2, "Two", 42)],
            true,
        )
        .unwrap();
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1), (1, 2)]);
        assert_eq!(item_row(&db, 1).0, "completed");
        // S1E1's bookmark is a paused rewatch on an already-ticked episode: kept.
        assert_eq!(bookmark(&db, 1, 1, 1).unwrap().position_ms, 120_000);
        // S1E2 was just ticked: its bookmark is cleared.
        assert!(bookmark(&db, 1, 1, 2).is_none());
        assert_eq!(
            file_rows(&db, 1)
                .iter()
                .map(|(_, w, _)| *w)
                .collect::<Vec<_>>(),
            vec![1, 1]
        );
        drop(db);
        remove_db_files(&path);

        // Fresh show where both episodes are missing: both bookmarks clear.
        let (db, path) = test_show_db("b3_season_all");
        db.save_playback_progress(1, 1, 1, 120_000, Some(2_400_000), 7)
            .unwrap();
        db.save_playback_progress(1, 1, 2, 600_000, Some(2_520_000), 12)
            .unwrap();
        db.mark_season_watched(
            1,
            1,
            &[ep_ref(1, "One", 40), ep_ref(2, "Two", 42)],
            true,
        )
        .unwrap();
        assert!(bookmark(&db, 1, 1, 1).is_none());
        assert!(bookmark(&db, 1, 1, 2).is_none());
        assert_eq!(item_row(&db, 1).0, "completed");
        drop(db);
        remove_db_files(&path);

        // set_file_watched on TV: same rules, idempotent on an already ticked
        // episode (no bookmark clear, no recompute).
        let (db, path) = test_show_db("b3_file_tv");
        db.save_playback_progress(1, 1, 1, 120_000, Some(2_400_000), 7)
            .unwrap();
        db.save_playback_progress(1, 1, 2, 600_000, Some(2_520_000), 12)
            .unwrap();
        db.set_file_watched(1, true).unwrap();
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1)]);
        assert!(bookmark(&db, 1, 1, 1).is_none());
        assert_eq!(bookmark(&db, 1, 1, 2).unwrap().position_ms, 600_000);
        assert_eq!(item_row(&db, 1).0, "in_progress");

        // Paused rewatch on the ticked episode, then tick again: untouched.
        db.save_playback_progress(1, 1, 1, 50_000, Some(2_400_000), 2)
            .unwrap();
        db.set_file_watched(1, true).unwrap();
        assert_eq!(bookmark(&db, 1, 1, 1).unwrap().position_ms, 50_000);

        db.set_file_watched(2, true).unwrap();
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1), (1, 2)]);
        assert!(bookmark(&db, 1, 1, 2).is_none());
        assert_eq!(bookmark(&db, 1, 1, 1).unwrap().position_ms, 50_000);
        assert_eq!(item_row(&db, 1).0, "completed");
        assert_eq!(
            file_rows(&db, 1)
                .iter()
                .map(|(_, w, _)| *w)
                .collect::<Vec<_>>(),
            vec![1, 1]
        );

        // Unticking recomputes; bookmarks are untouched.
        db.set_file_watched(2, false).unwrap();
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1)]);
        assert_eq!(item_row(&db, 1).0, "in_progress");
        assert_eq!(bookmark(&db, 1, 1, 1).unwrap().position_ms, 50_000);
        drop(db);
        remove_db_files(&path);

        // set_file_watched on a movie: ticking clears the movie's (0, 0)
        // bookmark and recomputes; unticking restores the recomputed status.
        let (db, path) = test_movie_db("b3_file_movie");
        db.save_playback_progress(1, 0, 0, 300_000, Some(7_200_000), 20)
            .unwrap();
        db.set_file_watched(1, true).unwrap();
        assert_eq!(item_row(&db, 1).0, "completed");
        assert_eq!(file_rows(&db, 1)[0].1, 1);
        assert!(bookmark(&db, 1, 0, 0).is_none());
        db.set_file_watched(1, false).unwrap();
        assert_eq!(file_rows(&db, 1)[0].1, 0);
        assert_eq!(item_row(&db, 1).0, "none");
        drop(db);
        remove_db_files(&path);
    }

    #[test]
    fn completed_movie_marks_files_watched_without_undo() {
        let (db, path) = test_movie_db("b3_movie_complete");
        let outcome = db.complete_title_manually(1, None, None, &[]).unwrap();
        assert_eq!(outcome.previous_status, "none");
        assert_eq!(outcome.status, "completed");
        assert!(outcome.added_episodes.is_empty());
        assert!(!outcome.can_undo);
        assert_eq!(file_rows(&db, 1)[0].1, 1);
        db.undo_manual_completion(1).unwrap();
        assert_eq!(item_row(&db, 1).0, "completed");
        assert_eq!(file_rows(&db, 1)[0].1, 1);
        drop(db);
        remove_db_files(&path);
    }

    #[test]
    fn complete_playable_ticks_new_episode_once_and_undo_restores_bookmark() {
        let (db, path) = test_show_db("b3_play_tv");
        db.mark_episode_watched(1, 1, 1, Some("One"), Some(40))
            .unwrap();
        let ep1_watched_at = db.get_watched_episodes(1).unwrap()[0].watched_at.clone();
        // S1E2 is paused; the player then finishes it.
        db.save_playback_progress(1, 1, 2, 500_000, Some(2_520_000), 30)
            .unwrap();

        let outcome = db
            .complete_playable(1, 1, 2, Some("Two"), Some(42), Some(2), Some(2_520_000))
            .unwrap();
        assert!(outcome.newly_watched);
        assert!(outcome.can_undo);
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1), (1, 2)]);
        assert_eq!(item_row(&db, 1).0, "completed");
        assert_eq!(item_row(&db, 1).5, Some(1));
        assert_eq!(item_row(&db, 1).6, Some(2));
        assert_eq!(
            file_rows(&db, 1)
                .iter()
                .map(|(_, w, _)| *w)
                .collect::<Vec<_>>(),
            vec![1, 1]
        );
        let done = bookmark(&db, 1, 1, 2).unwrap();
        assert!(done.finished_at.is_some());
        assert_eq!(done.position_ms, 0);
        assert_eq!(done.watch_seconds, 30); // watch time preserved
        assert_eq!(
            db.get_playback_state(1, 1, 2, Some(2_520_000))
                .unwrap()
                .resume_position_ms,
            0
        );

        // Undo removes the tick, restores the bookmark as paused and
        // recomputes (Completed -> Active).
        db.undo_playback_completion(1, 1, 2, 500_000).unwrap();
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1)]);
        assert_eq!(item_row(&db, 1).0, "in_progress");
        assert_eq!(
            file_rows(&db, 1)
                .iter()
                .map(|(_, w, _)| *w)
                .collect::<Vec<_>>(),
            vec![1, 0]
        );
        let restored = bookmark(&db, 1, 1, 2).unwrap();
        assert_eq!(restored.position_ms, 500_000);
        assert!(restored.finished_at.is_none());
        assert_eq!(restored.watch_seconds, 30);
        assert_eq!(
            db.get_playback_state(1, 1, 2, Some(2_520_000))
                .unwrap()
                .resume_position_ms,
            500_000
        );

        // Rewatch of the already-ticked S1E1: no new tick, no undo, no status
        // change, watched_at untouched; the row is only stamped finished.
        let item_before = item_row(&db, 1);
        db.save_playback_progress(1, 1, 1, 200_000, Some(2_400_000), 6)
            .unwrap();
        let rewatch = db
            .complete_playable(1, 1, 1, Some("One"), Some(40), Some(1), Some(2_400_000))
            .unwrap();
        assert!(!rewatch.newly_watched);
        assert!(!rewatch.can_undo);
        assert_eq!(item_row(&db, 1), item_before);
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1)]);
        assert_eq!(db.get_watched_episodes(1).unwrap()[0].watched_at, ep1_watched_at);
        let finished = bookmark(&db, 1, 1, 1).unwrap();
        assert!(finished.finished_at.is_some());
        assert_eq!(finished.position_ms, 0);
        assert_eq!(finished.watch_seconds, 6);
        db.undo_playback_completion(1, 1, 1, 200_000).unwrap();
        assert_eq!(bookmark(&db, 1, 1, 1).unwrap().position_ms, 0);

        drop(db);
        remove_db_files(&path);
    }

    #[test]
    fn complete_playable_movie_file_and_movie_without_file() {
        let (db, path) = test_movie_db("b3_play_movie");
        db.save_playback_progress(1, 0, 0, 300_000, Some(7_200_000), 20)
            .unwrap();
        let outcome = db
            .complete_playable(1, 0, 0, None, None, None, Some(7_200_000))
            .unwrap();
        assert!(outcome.newly_watched);
        assert!(outcome.can_undo);
        assert_eq!(item_row(&db, 1).0, "completed");
        assert_eq!(file_rows(&db, 1)[0].1, 1);
        let done = bookmark(&db, 1, 0, 0).unwrap();
        assert!(done.finished_at.is_some());
        assert_eq!(done.position_ms, 0);
        assert_eq!(done.watch_seconds, 20);

        // Undo restores the file flag and turns the bookmark paused again.
        db.undo_playback_completion(1, 0, 0, 300_000).unwrap();
        assert_eq!(item_row(&db, 1).0, "none");
        assert_eq!(file_rows(&db, 1)[0].1, 0);
        let restored = bookmark(&db, 1, 0, 0).unwrap();
        assert_eq!(restored.position_ms, 300_000);
        assert!(restored.finished_at.is_none());
        assert_eq!(restored.watch_seconds, 20);

        // Second completion (rewatch): already watched -> no undo, no status
        // change; the earlier Undo record is dropped.
        db.save_playback_progress(1, 0, 0, 10_000, Some(7_200_000), 1)
            .unwrap();
        let first = db
            .complete_playable(1, 0, 0, None, None, Some(1), Some(7_200_000))
            .unwrap();
        assert!(first.newly_watched);
        let item_after_first = item_row(&db, 1);
        db.save_playback_progress(1, 0, 0, 10_000, Some(7_200_000), 1)
            .unwrap();
        let second = db
            .complete_playable(1, 0, 0, None, None, Some(1), Some(7_200_000))
            .unwrap();
        assert!(!second.newly_watched);
        assert!(!second.can_undo);
        assert_eq!(item_row(&db, 1), item_after_first);
        assert_eq!(item_row(&db, 1).0, "completed");
        assert_eq!(file_rows(&db, 1)[0].1, 1);
        // No undo record for the rewatch, so Undo does nothing.
        db.undo_playback_completion(1, 0, 0, 10_000).unwrap();
        assert_eq!(item_row(&db, 1), item_after_first);
        assert_eq!(bookmark(&db, 1, 0, 0).unwrap().position_ms, 0);
        drop(db);
        remove_db_files(&path);

        // Movie with no indexed file: completion marks the title Completed
        // directly (snapshot undo), and Undo restores status + bookmark.
        let path = temp_db_path("b3_play_movie_nofile");
        let db = Database::init(path.clone()).unwrap();
        {
            let conn = db.conn.lock().unwrap();
            conn.execute(
                "INSERT INTO media_items (media_type, title, added_at)
                 VALUES ('movie', 'Loose Movie', '2026-01-01T00:00:00Z')",
                [],
            )
            .unwrap();
        }
        db.save_playback_progress(1, 0, 0, 240_000, Some(7_200_000), 15)
            .unwrap();
        let outcome = db
            .complete_playable(1, 0, 0, None, None, None, Some(7_200_000))
            .unwrap();
        assert!(outcome.newly_watched);
        assert!(outcome.can_undo);
        assert_eq!(item_row(&db, 1).0, "completed");
        let done = bookmark(&db, 1, 0, 0).unwrap();
        assert!(done.finished_at.is_some());
        assert_eq!(done.position_ms, 0);
        assert_eq!(done.watch_seconds, 15);

        db.undo_playback_completion(1, 0, 0, 240_000).unwrap();
        assert_eq!(item_row(&db, 1).0, "none");
        let restored = bookmark(&db, 1, 0, 0).unwrap();
        assert_eq!(restored.position_ms, 240_000);
        assert!(restored.finished_at.is_none());
        assert_eq!(restored.watch_seconds, 15);

        // Rewatch of the completed movie with no file: no Undo, status stays.
        let first = db
            .complete_playable(1, 0, 0, None, None, None, Some(7_200_000))
            .unwrap();
        assert!(first.newly_watched);
        let item_after_first = item_row(&db, 1);
        db.save_playback_progress(1, 0, 0, 5_000, Some(7_200_000), 1)
            .unwrap();
        let second = db
            .complete_playable(1, 0, 0, None, None, None, Some(7_200_000))
            .unwrap();
        assert!(!second.newly_watched);
        assert!(!second.can_undo);
        assert_eq!(item_row(&db, 1), item_after_first);
        assert_eq!(item_row(&db, 1).0, "completed");
        db.undo_playback_completion(1, 0, 0, 5_000).unwrap();
        assert_eq!(item_row(&db, 1).0, "completed");
        assert_eq!(bookmark(&db, 1, 0, 0).unwrap().position_ms, 0);

        drop(db);
        remove_db_files(&path);
    }

    // --- B5: home shelf, Next Episode picking, paused info, title bookmarks ---

    fn w(season: i32, episode: i32, at: &str) -> (i32, i32, String) {
        (season, episode, at.to_string())
    }

    fn card_triples(cards: &[ShelfCard]) -> Vec<(i64, i32, i32)> {
        cards
            .iter()
            .map(|c| (c.media_item_id, c.season_number, c.episode_number))
            .collect()
    }

    fn set_progress_updated(db: &Database, media_id: i64, season: i32, episode: i32, at: &str) {
        db.conn
            .lock()
            .unwrap()
            .execute(
                "UPDATE playback_progress SET updated_at = ?1
                 WHERE media_item_id = ?2 AND season_number = ?3 AND episode_number = ?4",
                params![at, media_id, season, episode],
            )
            .unwrap();
    }

    fn tick_row(db: &Database, media_id: i64, season: i32, episode: i32, at: &str) {
        db.conn
            .lock()
            .unwrap()
            .execute(
                "INSERT INTO watched_episodes
                     (media_item_id, season_number, episode_number, watched_at)
                 VALUES (?1, ?2, ?3, ?4)",
                params![media_id, season, episode, at],
            )
            .unwrap();
    }

    #[test]
    fn is_resumable_position_rules() {
        assert!(!is_resumable_position(0, Some(7_200_000)));
        assert!(!is_resumable_position(14_999, Some(7_200_000)));
        assert!(is_resumable_position(15_000, Some(7_200_000)));
        // Exactly 60 s before the end still resumes; one ms later does not.
        assert!(is_resumable_position(7_140_000, Some(7_200_000)));
        assert!(!is_resumable_position(7_140_001, Some(7_200_000)));
        // Unknown / non-positive duration: anything >= 15 s is resumable.
        assert!(!is_resumable_position(14_999, None));
        assert!(is_resumable_position(15_000, None));
        assert!(is_resumable_position(60_000, Some(0)));
        assert!(is_resumable_position(60_000, Some(-5)));
    }

    #[test]
    fn pick_next_episode_rules() {
        // Empty episode list -> nothing to suggest.
        assert!(pick_next_episode(&[], &[]).is_none());

        let five: Vec<EpisodeSeed> = (1..=5).map(|n| seed(1, n, "Ep", 40)).collect();

        // Nothing ticked -> first episode.
        let got = pick_next_episode(&five, &[]).unwrap();
        assert_eq!((got.season_number, got.episode_number), (1, 1));

        // Anchor is the latest ticked episode in series order S1E1..S1E3 -> S1E4.
        let got = pick_next_episode(
            &five,
            &[
                w(1, 2, "2026-01-02T00:00:00Z"),
                w(1, 3, "2026-01-03T00:00:00Z"),
                w(1, 1, "2026-01-01T00:00:00Z"),
            ],
        )
        .unwrap();
        assert_eq!((got.season_number, got.episode_number), (1, 4));

        // S1E1-E3 + S1E5 ticked (E5 latest) -> nothing after the anchor, so
        // gap fill picks the first unticked episode before it (S1E4).
        let got = pick_next_episode(
            &five,
            &[
                w(1, 1, "2026-01-01T00:00:00Z"),
                w(1, 2, "2026-01-02T00:00:00Z"),
                w(1, 3, "2026-01-03T00:00:00Z"),
                w(1, 5, "2026-01-05T00:00:00Z"),
            ],
        )
        .unwrap();
        assert_eq!((got.season_number, got.episode_number), (1, 4));

        // Latest watched_at wins over series order: E1 is the latest tick, so
        // the next unticked episode after E1 is E3 (an E4 anchor would give E5).
        let got = pick_next_episode(
            &five,
            &[
                w(1, 2, "2026-01-02T00:00:00Z"),
                w(1, 4, "2026-01-03T00:00:00Z"),
                w(1, 1, "2026-01-09T00:00:00Z"),
            ],
        )
        .unwrap();
        assert_eq!((got.season_number, got.episode_number), (1, 3));

        // Tie on watched_at -> the later episode is the anchor.
        let got = pick_next_episode(
            &five,
            &[
                w(1, 1, "2026-01-05T00:00:00Z"),
                w(1, 2, "2026-01-05T00:00:00Z"),
            ],
        )
        .unwrap();
        assert_eq!((got.season_number, got.episode_number), (1, 3));

        // Finale ticked, everything before it ticked -> None (Completed).
        let all: Vec<(i32, i32, String)> = (1..=5)
            .map(|n| w(1, n, "2026-01-01T00:00:00Z"))
            .collect();
        assert!(pick_next_episode(&five, &all).is_none());

        // Multi-season: S3E5 anchor picks S3E6, not S1E1.
        let mixed = vec![
            seed(1, 1, "Pilot", 40),
            seed(2, 1, "S2", 40),
            seed(3, 5, "Five", 40),
            seed(3, 6, "Six", 40),
        ];
        let got = pick_next_episode(
            &mixed,
            &[
                w(1, 1, "2026-01-01T00:00:00Z"),
                w(2, 1, "2026-01-02T00:00:00Z"),
                w(3, 5, "2026-01-03T00:00:00Z"),
            ],
        )
        .unwrap();
        assert_eq!((got.season_number, got.episode_number), (3, 6));

        // Finale S3E6 is the anchor, S1E1 and S2E1 are unticked -> gap fill S1E1.
        let got = pick_next_episode(
            &mixed,
            &[
                w(2, 1, "2026-01-01T00:00:00Z"),
                w(3, 5, "2026-01-02T00:00:00Z"),
                w(3, 6, "2026-01-03T00:00:00Z"),
            ],
        )
        .unwrap();
        assert_eq!((got.season_number, got.episode_number), (1, 1));

        // Unsorted episode list still resolves in series order.
        let shuffled = vec![seed(2, 1, "S2", 40), seed(1, 2, "Two", 40), seed(1, 1, "One", 40)];
        let got = pick_next_episode(&shuffled, &[]).unwrap();
        assert_eq!((got.season_number, got.episode_number), (1, 1));
    }

    #[test]
    fn home_shelf_paused_sections_classification_and_ordering() {
        let path = temp_db_path("b5_shelf_paused");
        let db = Database::init(path.clone()).unwrap();
        {
            let conn = db.conn.lock().unwrap();
            conn.execute_batch(
                "INSERT INTO media_items (id, media_type, title, tmdb_id, track_status, added_at) VALUES
                    (1, 'movie', 'Movie A', NULL, 'planned', '2026-01-01T00:00:00Z'),
                    (2, 'tv', 'Show B', 111, 'in_progress', '2026-01-01T00:00:00Z'),
                    (3, 'tv', 'Show C', 222, 'completed', '2026-01-01T00:00:00Z'),
                    (4, 'movie', 'Movie D', NULL, 'completed', '2026-01-01T00:00:00Z'),
                    (5, 'tv', 'Show E', 333, 'on_hold', '2026-01-01T00:00:00Z'),
                    (6, 'movie', 'Movie F', NULL, 'none', '2026-01-01T00:00:00Z'),
                    (7, 'movie', 'Movie G', NULL, 'none', '2026-01-01T00:00:00Z'),
                    (8, 'movie', 'Movie H', NULL, 'dropped', '2026-01-01T00:00:00Z');
                 INSERT INTO media_files (media_item_id, file_path, file_name, season, episode, episode_title, added_at) VALUES
                    (1, 'C:/movies/a.mkv', 'a.mkv', NULL, NULL, NULL, '2026-01-01T00:00:00Z'),
                    (2, 'C:/shows/b/s01e02.mkv', 's01e02.mkv', 1, 2, 'B Two', '2026-01-01T00:00:00Z'),
                    (2, 'C:/shows/b/s01e03.mkv', 's01e03.mkv', 1, 3, 'B Three', '2026-01-01T00:00:00Z'),
                    (3, 'C:/shows/c/s02e04.mkv', 's02e04.mkv', 2, 4, 'C Four', '2026-01-01T00:00:00Z'),
                    (4, 'C:/movies/d.mkv', 'd.mkv', NULL, NULL, NULL, '2026-01-01T00:00:00Z'),
                    (5, 'C:/shows/e/s01e01.mkv', 's01e01.mkv', 1, 1, 'E One', '2026-01-01T00:00:00Z');",
            )
            .unwrap();
        }
        let dur = Some(2_700_000);
        db.save_playback_progress(1, 0, 0, 600_000, Some(7_200_000), 10).unwrap();
        db.save_playback_progress(2, 1, 2, 300_000, dur, 10).unwrap();
        db.save_playback_progress(2, 1, 3, 600_000, dur, 10).unwrap();
        db.save_playback_progress(3, 2, 4, 900_000, dur, 10).unwrap();
        db.save_playback_progress(4, 0, 0, 1_000_000, Some(7_200_000), 10).unwrap();
        db.save_playback_progress(5, 1, 1, 60_000, dur, 10).unwrap();
        db.save_playback_progress(8, 0, 0, 100_000, Some(3_600_000), 10).unwrap();
        // Not cards: below 15 s, inside the last 60 s, and a finished row.
        db.save_playback_progress(6, 0, 0, 10_000, Some(7_200_000), 1).unwrap();
        db.save_playback_progress(7, 0, 0, 7_170_000, Some(7_200_000), 1).unwrap();
        db.save_playback_progress(6, 1, 1, 300_000, dur, 5).unwrap();
        {
            let conn = db.conn.lock().unwrap();
            conn.execute(
                "UPDATE playback_progress SET finished_at = '2026-01-05T00:00:00Z'
                 WHERE media_item_id = 6 AND season_number = 1 AND episode_number = 1",
                [],
            )
            .unwrap();
        }
        set_progress_updated(&db, 1, 0, 0, "2026-03-01T10:00:00Z");
        set_progress_updated(&db, 2, 1, 2, "2026-03-01T12:00:00Z");
        set_progress_updated(&db, 2, 1, 3, "2026-03-01T11:00:00Z");
        set_progress_updated(&db, 3, 2, 4, "2026-03-02T09:00:00Z");
        set_progress_updated(&db, 4, 0, 0, "2026-03-03T09:00:00Z");
        set_progress_updated(&db, 5, 1, 1, "2026-03-04T09:00:00Z");
        set_progress_updated(&db, 8, 0, 0, "2026-03-01T09:00:00Z");

        let (watching, rewatching) = db.list_home_shelf_paused().unwrap();
        // Non-Completed titles (planned, active, on hold, dropped), newest first.
        assert_eq!(
            card_triples(&watching),
            vec![
                (5, 1, 1),
                (2, 1, 2),
                (2, 1, 3),
                (1, 0, 0),
                (8, 0, 0),
            ]
        );
        // Completed titles (show and movie), newest first.
        assert_eq!(card_triples(&rewatching), vec![(4, 0, 0), (3, 2, 4)]);

        // Cards carry the still/title metadata and the local file they resume.
        let show_b_e2 = watching.iter().find(|c| c.media_item_id == 2 && c.episode_number == 2).unwrap();
        assert_eq!(show_b_e2.title, "Show B");
        assert_eq!(show_b_e2.media_type, "tv");
        assert_eq!(show_b_e2.season_number, 1);
        assert_eq!(show_b_e2.episode_title.as_deref(), Some("B Two"));
        assert_eq!(show_b_e2.file_path.as_deref(), Some("C:/shows/b/s01e02.mkv"));
        assert!(show_b_e2.file_id.is_some());
        let movie_a = watching.iter().find(|c| c.media_item_id == 1).unwrap();
        assert_eq!(movie_a.file_path.as_deref(), Some("C:/movies/a.mkv"));
        assert!(movie_a.episode_title.is_none());
        let movie_h = watching.iter().find(|c| c.media_item_id == 8).unwrap();
        assert!(movie_h.file_id.is_none());
        assert!(movie_h.file_path.is_none());

        // A status flip moves the card between sections; the bookmark is kept
        // and never dropped, and flipping back moves it back.
        db.conn
            .lock()
            .unwrap()
            .execute("UPDATE media_items SET track_status = 'completed' WHERE id = 5", [])
            .unwrap();
        let (watching, rewatching) = db.list_home_shelf_paused().unwrap();
        assert_eq!(
            card_triples(&watching),
            vec![(2, 1, 2), (2, 1, 3), (1, 0, 0), (8, 0, 0)]
        );
        assert_eq!(
            card_triples(&rewatching),
            vec![(5, 1, 1), (4, 0, 0), (3, 2, 4)]
        );
        assert_eq!(bookmark(&db, 5, 1, 1).unwrap().position_ms, 60_000);
        db.conn
            .lock()
            .unwrap()
            .execute("UPDATE media_items SET track_status = 'in_progress' WHERE id = 5", [])
            .unwrap();
        let (watching, rewatching) = db.list_home_shelf_paused().unwrap();
        assert_eq!(card_triples(&watching)[0], (5, 1, 1));
        assert_eq!(card_triples(&rewatching), vec![(4, 0, 0), (3, 2, 4)]);

        // Dismissing one bookmark removes only that card; the other bookmark
        // on the same title stays.
        db.dismiss_bookmark(2, 1, 3).unwrap();
        let (watching, _) = db.list_home_shelf_paused().unwrap();
        assert_eq!(
            card_triples(&watching),
            vec![(5, 1, 1), (2, 1, 2), (1, 0, 0), (8, 0, 0)]
        );
        assert!(bookmark(&db, 2, 1, 3).is_none());

        drop(db);
        remove_db_files(&path);
    }

    #[test]
    fn home_shelf_paused_caps_each_section_at_twelve() {
        let path = temp_db_path("b5_shelf_cap");
        let db = Database::init(path.clone()).unwrap();
        // 1..=14: non-Completed (Continue Watching); 15..=28: Completed
        // (Continue Rewatching). Each section has more rows than its cap.
        for i in 1..=28 {
            let status = if i <= 14 { "in_progress" } else { "completed" };
            db.conn
                .lock()
                .unwrap()
                .execute(
                    "INSERT INTO media_items (id, media_type, title, track_status, added_at)
                     VALUES (?1, 'movie', ?2, ?3, '2026-01-01T00:00:00Z')",
                    params![i, format!("Movie {i}"), status],
                )
                .unwrap();
            db.save_playback_progress(i, 0, 0, 600_000, Some(7_200_000), 5)
                .unwrap();
            let day = if i <= 14 { i } else { i - 14 };
            set_progress_updated(&db, i, 0, 0, &format!("2026-04-{:02}T00:00:00Z", day));
        }
        let (watching, rewatching) = db.list_home_shelf_paused().unwrap();
        assert_eq!(
            watching.iter().map(|c| c.media_item_id).collect::<Vec<_>>(),
            (3..=14).rev().collect::<Vec<_>>()
        );
        assert_eq!(
            rewatching.iter().map(|c| c.media_item_id).collect::<Vec<_>>(),
            (17..=28).rev().collect::<Vec<_>>()
        );

        drop(db);
        remove_db_files(&path);
    }

    #[test]
    fn dismiss_bookmark_clears_only_the_bookmark() {
        let (db, path) = test_show_db("b5_dismiss");
        assert!(db
            .mark_episode_watched(1, 1, 1, Some("Pilot"), Some(42))
            .unwrap());
        let status_before = item_row(&db, 1);
        // A paused rewatch on the ticked episode and a paused next episode.
        db.save_playback_progress(1, 1, 1, 300_000, Some(2_520_000), 5)
            .unwrap();
        db.save_playback_progress(1, 1, 2, 200_000, Some(2_520_000), 5)
            .unwrap();

        db.dismiss_bookmark(1, 1, 1).unwrap();
        assert!(bookmark(&db, 1, 1, 1).is_none());
        assert_eq!(watched_pairs(&db, 1), vec![(1, 1)]);
        assert_eq!(item_row(&db, 1), status_before);
        assert_eq!(bookmark(&db, 1, 1, 2).unwrap().position_ms, 200_000);

        // Title bookmarks list only the remaining resumable bookmark.
        let marks = db.list_title_bookmarks(1).unwrap();
        assert_eq!(marks.len(), 1);
        assert_eq!((marks[0].season_number, marks[0].episode_number), (1, 2));

        // Non-resumable rows (< 15 s) are not listed as title bookmarks.
        db.save_playback_progress(1, 2, 1, 5_000, Some(2_520_000), 1)
            .unwrap();
        let marks = db.list_title_bookmarks(1).unwrap();
        assert_eq!(marks.len(), 1);
        assert_eq!((marks[0].season_number, marks[0].episode_number), (1, 2));

        drop(db);
        remove_db_files(&path);
    }

    #[test]
    fn list_next_episode_shows_selects_active_unpaused_shows() {
        let path = temp_db_path("b5_shelf_shows");
        let db = Database::init(path.clone()).unwrap();
        {
            let conn = db.conn.lock().unwrap();
            conn.execute_batch(
                "INSERT INTO media_items (id, media_type, title, tmdb_id, track_status, last_watched_at, added_at) VALUES
                    (1, 'tv', 'Active Unpaused', 111, 'in_progress', '2026-02-01T00:00:00Z', '2026-01-01T00:00:00Z'),
                    (2, 'tv', 'Active Paused', 222, 'in_progress', '2026-02-05T00:00:00Z', '2026-01-01T00:00:00Z'),
                    (3, 'tv', 'Completed Show', 333, 'completed', '2026-02-06T00:00:00Z', '2026-01-01T00:00:00Z'),
                    (4, 'tv', 'On Hold Show', 444, 'on_hold', '2026-02-07T00:00:00Z', '2026-01-01T00:00:00Z'),
                    (5, 'tv', 'Active No TMDB', NULL, 'in_progress', '2026-02-08T00:00:00Z', '2026-01-01T00:00:00Z'),
                    (6, 'movie', 'Active Movie', 555, 'in_progress', '2026-02-09T00:00:00Z', '2026-01-01T00:00:00Z'),
                    (7, 'tv', 'Active Newer', 777, 'in_progress', '2026-02-03T00:00:00Z', '2026-01-01T00:00:00Z'),
                    (8, 'tv', 'Active Finished Only', 888, 'in_progress', '2026-01-15T00:00:00Z', '2026-01-01T00:00:00Z');",
            )
            .unwrap();
        }
        // Item 2 has a resumable bookmark -> excluded while paused.
        db.save_playback_progress(2, 1, 1, 300_000, Some(2_700_000), 5)
            .unwrap();
        // Item 1 has only a non-resumable bookmark -> still included.
        db.save_playback_progress(1, 1, 1, 5_000, Some(2_700_000), 1)
            .unwrap();
        // Item 8 has only a finished row -> still included.
        db.save_playback_progress(8, 1, 1, 300_000, Some(2_700_000), 5)
            .unwrap();
        db.conn
            .lock()
            .unwrap()
            .execute(
                "UPDATE playback_progress SET finished_at = '2026-01-10T00:00:00Z'
                 WHERE media_item_id = 8",
                [],
            )
            .unwrap();

        let shows = db.list_next_episode_shows().unwrap();
        // Newest activity first: item 7 (2026-02-03) before item 1 (2026-02-01).
        assert_eq!(
            shows.iter().map(|s| s.media_item_id).collect::<Vec<_>>(),
            vec![7, 1, 8]
        );
        let first = shows.iter().find(|s| s.media_item_id == 1).unwrap();
        assert_eq!(first.tmdb_id, 111);
        assert_eq!(first.title, "Active Unpaused");

        // Dismissing the paused bookmark makes item 2 eligible (newest first).
        db.dismiss_bookmark(2, 1, 1).unwrap();
        let shows = db.list_next_episode_shows().unwrap();
        assert_eq!(
            shows.iter().map(|s| s.media_item_id).collect::<Vec<_>>(),
            vec![2, 7, 1, 8]
        );

        drop(db);
        remove_db_files(&path);
    }

    #[test]
    fn next_episode_for_show_attaches_local_file_and_respects_ticks() {
        let (db, path) = test_show_db("b5_next_ep");
        let show = ShelfShow {
            media_item_id: 1,
            tmdb_id: 42,
            title: "Test Show".to_string(),
            year: Some(2020),
            poster_local_path: None,
            backdrop_local_path: None,
            activity_at: String::new(),
        };
        let seeds = vec![
            seed(1, 1, "One", 40),
            seed(1, 2, "Two", 42),
            seed(1, 3, "Three", 44),
            seed(2, 1, "Four", 45),
        ];

        // Nothing ticked -> first episode, local file attached.
        let card = db.next_episode_for_show(&show, &seeds).unwrap().unwrap();
        assert_eq!((card.season_number, card.episode_number), (1, 1));
        assert_eq!(card.episode_title.as_deref(), Some("One"));
        assert_eq!(card.runtime, Some(40));
        assert_eq!(card.file_path.as_deref(), Some("C:/shows/s01e01.mkv"));
        assert!(card.file_id.is_some());
        assert_eq!(card.media_type, "tv");
        assert_eq!(card.title, "Test Show");

        // Ticks S1E1, S1E2 and S2E1 (out of order) -> gap fill picks S1E3
        // which is not on disk.
        tick_row(&db, 1, 1, 1, "2026-01-01T00:00:00Z");
        tick_row(&db, 1, 1, 2, "2026-01-02T00:00:00Z");
        tick_row(&db, 1, 2, 1, "2026-01-03T00:00:00Z");
        let card = db.next_episode_for_show(&show, &seeds).unwrap().unwrap();
        assert_eq!((card.season_number, card.episode_number), (1, 3));
        assert!(card.file_id.is_none());
        assert!(card.file_path.is_none());

        // Everything ticked -> no Next Episode card.
        tick_row(&db, 1, 1, 3, "2026-01-04T00:00:00Z");
        assert!(db.next_episode_for_show(&show, &seeds).unwrap().is_none());

        // Empty episode list (TMDB unavailable) -> no card either.
        let empty_show = ShelfShow {
            media_item_id: 1,
            ..show
        };
        assert!(db.next_episode_for_show(&empty_show, &[]).unwrap().is_none());

        drop(db);
        remove_db_files(&path);
    }

    #[test]
    fn show_page_next_episode_gates_by_status_pause_and_ticks() {
        let (db, path) = test_show_db("b6_show_ep");
        let seeds = vec![
            seed(1, 1, "Pilot", 40),
            seed(1, 2, "Two", 41),
            seed(1, 3, "Three", 42),
            seed(2, 1, "Four", 43),
        ];
        // Untracked show without a TMDB id -> no card.
        assert!(db.next_episode_show(1).unwrap().is_none());

        // Active with a TMDB id, nothing ticked -> first episode, local file
        // attached.
        db.conn
            .lock()
            .unwrap()
            .execute_batch(
                "UPDATE media_items SET tmdb_id = 42, track_status = 'in_progress' WHERE id = 1;",
            )
            .unwrap();
        let show = db.next_episode_show(1).unwrap().unwrap();
        let card = db.next_episode_for_show(&show, &seeds).unwrap().unwrap();
        assert_eq!((card.season_number, card.episode_number), (1, 1));
        assert_eq!(card.file_id, Some(1));
        assert_eq!(card.file_path.as_deref(), Some("C:/shows/s01e01.mkv"));

        // A paused bookmark suppresses the card; X (dismiss) brings it back.
        db.save_playback_progress(1, 1, 2, 300_000, Some(2_400_000), 5)
            .unwrap();
        assert!(db.next_episode_show(1).unwrap().is_none());
        db.dismiss_bookmark(1, 1, 2).unwrap();
        assert!(db.next_episode_show(1).unwrap().is_some());

        // S1E1, S1E3 and S2E1 ticked out of order -> anchor is S2E1 (latest
        // watched_at), nothing follows it, so gap fill picks S1E2 (on disk).
        tick_row(&db, 1, 1, 1, "2026-01-01T00:00:00Z");
        tick_row(&db, 1, 1, 3, "2026-01-02T00:00:00Z");
        tick_row(&db, 1, 2, 1, "2026-01-03T00:00:00Z");
        let show = db.next_episode_show(1).unwrap().unwrap();
        let card = db.next_episode_for_show(&show, &seeds).unwrap().unwrap();
        assert_eq!((card.season_number, card.episode_number), (1, 2));
        assert_eq!(card.file_path.as_deref(), Some("C:/shows/s01e02.mkv"));

        // A paused rewatch on the already-ticked S1E1 suppresses the card while
        // paused; dismissing it does not move the anchor (S1E2 is still next).
        db.save_playback_progress(1, 1, 1, 200_000, Some(2_400_000), 4)
            .unwrap();
        assert!(db.next_episode_show(1).unwrap().is_none());
        db.dismiss_bookmark(1, 1, 1).unwrap();
        let show = db.next_episode_show(1).unwrap().unwrap();
        let card = db.next_episode_for_show(&show, &seeds).unwrap().unwrap();
        assert_eq!((card.season_number, card.episode_number), (1, 2));

        // On Hold, Dropped and Completed shows get no card while unpaused.
        for status in ["on_hold", "dropped", "completed"] {
            db.conn
                .lock()
                .unwrap()
                .execute(
                    "UPDATE media_items SET track_status = ?1 WHERE id = 1",
                    params![status],
                )
                .unwrap();
            assert!(db.next_episode_show(1).unwrap().is_none());
        }
        db.conn
            .lock()
            .unwrap()
            .execute(
                "UPDATE media_items SET track_status = 'in_progress' WHERE id = 1",
                [],
            )
            .unwrap();
        assert!(db.next_episode_show(1).unwrap().is_some());

        // Every episode ticked -> active show with no episode left to suggest.
        tick_row(&db, 1, 1, 2, "2026-01-04T00:00:00Z");
        let show = db.next_episode_show(1).unwrap().unwrap();
        assert!(db.next_episode_for_show(&show, &seeds).unwrap().is_none());

        drop(db);
        remove_db_files(&path);
    }

    #[test]
    fn attach_paused_newest_resumable_bookmark_wins_with_local_file() {
        let (db, path) = test_show_db("b5_attach");
        db.conn
            .lock()
            .unwrap()
            .execute_batch(
                "INSERT INTO media_items (id, media_type, title, added_at)
                 VALUES (2, 'movie', 'Test Movie', '2026-01-01T00:00:00Z');
                 INSERT INTO media_files (media_item_id, file_path, file_name, added_at)
                 VALUES (2, 'C:/movies/m.mkv', 'm.mkv', '2026-01-01T00:00:00Z');",
            )
            .unwrap();
        db.save_playback_progress(1, 1, 1, 100_000, Some(2_520_000), 5)
            .unwrap();
        db.save_playback_progress(1, 1, 2, 200_000, Some(2_520_000), 5)
            .unwrap();
        db.save_playback_progress(2, 0, 0, 300_000, Some(7_200_000), 5)
            .unwrap();
        set_progress_updated(&db, 1, 1, 1, "2026-05-01T00:00:00Z");
        set_progress_updated(&db, 1, 1, 2, "2026-05-02T00:00:00Z");
        set_progress_updated(&db, 2, 0, 0, "2026-05-01T00:00:00Z");

        let items = db.list_media(&MediaQuery::default()).unwrap();
        let show = items.iter().find(|i| i.id == 1).unwrap();
        let paused = show.paused.as_ref().expect("show paused");
        assert_eq!((paused.season_number, paused.episode_number), (1, 2));
        assert_eq!(paused.position_ms, 200_000);
        assert_eq!(paused.duration_ms, Some(2_520_000));
        assert_eq!(paused.file_path.as_deref(), Some("C:/shows/s01e02.mkv"));
        let movie = items.iter().find(|i| i.id == 2).unwrap();
        let paused = movie.paused.as_ref().expect("movie paused");
        assert_eq!((paused.season_number, paused.episode_number), (0, 0));
        assert_eq!(paused.position_ms, 300_000);
        assert_eq!(paused.file_path.as_deref(), Some("C:/movies/m.mkv"));

        // Title detail attaches the same paused info.
        let detail = db.get_media_detail(1).unwrap();
        let paused = detail.item.paused.as_ref().expect("detail paused");
        assert_eq!((paused.season_number, paused.episode_number), (1, 2));

        // A newer non-resumable bookmark does not replace the paused one.
        db.save_playback_progress(1, 1, 2, 10_000, Some(2_520_000), 1)
            .unwrap();
        set_progress_updated(&db, 1, 1, 2, "2026-05-03T00:00:00Z");
        let detail = db.get_media_detail(1).unwrap();
        let paused = detail.item.paused.as_ref().expect("still paused");
        assert_eq!((paused.season_number, paused.episode_number), (1, 1));
        assert_eq!(paused.position_ms, 100_000);

        // A paused episode with no local file has no file path to resume.
        db.save_playback_progress(1, 3, 1, 400_000, Some(2_520_000), 5)
            .unwrap();
        set_progress_updated(&db, 1, 3, 1, "2026-05-04T00:00:00Z");
        let detail = db.get_media_detail(1).unwrap();
        let paused = detail.item.paused.as_ref().expect("paused");
        assert_eq!((paused.season_number, paused.episode_number), (3, 1));
        assert!(paused.file_path.is_none());

        drop(db);
        remove_db_files(&path);
    }

    fn empty_entries_query() -> EntriesQuery {
        EntriesQuery {
            media_type: None,
            entry_type: None,
            status: None,
            tier: None,
            sort_by: None,
            search: None,
        }
    }

    fn empty_diary_query() -> DiaryQuery {
        DiaryQuery {
            media_type: None,
            entry_type: None,
            tier: None,
            year: None,
            month: None,
            rewatches_only: None,
            search: None,
        }
    }

    #[test]
    fn removing_title_keeps_entries_as_snapshots() {
        let (db, path) = test_movie_db("snapshot_keep");
        db.conn
            .lock()
            .unwrap()
            .execute(
                "UPDATE media_items
                 SET year = 2020, poster_local_path = '/posters/m.jpg', runtime = 123
                 WHERE id = 1",
                [],
            )
            .unwrap();

        let saved = db
            .save_entry(&entry_input(Some("completed"), Some("A"), Some("Great")), &[])
            .unwrap();
        let entry_id = saved.entry_id;

        // While the title exists, entries report media_exists = true and read
        // live title fields.
        let live = db.list_all_entries(&empty_entries_query()).unwrap();
        assert_eq!(live.len(), 1);
        assert!(live[0].media_exists);
        assert_eq!(live[0].title, "Test Movie");
        assert_eq!(live[0].year, Some(2020));

        // Remove the title from the library (keep files -> path ignored).
        db.remove_media_items(&[1], true).unwrap();
        assert!(db.get_media_detail(1).is_err());

        // The entry survives as a detached snapshot.
        let entries = db.list_all_entries(&empty_entries_query()).unwrap();
        assert_eq!(entries.len(), 1);
        let entry = &entries[0];
        assert!(!entry.media_exists);
        assert_eq!(entry.media_item_id, 1);
        assert_eq!(entry.title, "Test Movie");
        assert_eq!(entry.media_type, "movie");
        assert_eq!(entry.year, Some(2020));
        assert_eq!(entry.poster_local_path.as_deref(), Some("/posters/m.jpg"));
        assert_eq!(entry.status.as_deref(), Some("completed"));
        assert_eq!(entry.tier.as_deref(), Some("A"));
        assert_eq!(entry.body.as_deref(), Some("Great"));

        let diary = db.get_unified_diary(&empty_diary_query()).unwrap();
        assert_eq!(diary.items.len(), 1);
        assert!(!diary.items[0].media_exists);
        assert_eq!(diary.items[0].title, "Test Movie");
        assert_eq!(diary.items[0].year, Some(2020));

        // Editing the detached entry still works and keeps its snapshot.
        let mut edit = entry_input(Some("completed"), Some("A"), Some("Updated"));
        edit.entry_id = Some(entry_id);
        db.save_entry(&edit, &[]).unwrap();
        let entries = db.list_all_entries(&empty_entries_query()).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].body.as_deref(), Some("Updated"));
        assert_eq!(entries[0].title, "Test Movie");
        assert!(!entries[0].media_exists);

        // Creating a brand new entry for a removed title is rejected.
        let fresh = db.save_entry(&entry_input(None, None, Some("New")), &[]);
        assert!(fresh.is_err());

        drop(db);
        remove_db_files(&path);
    }

    #[test]
    fn removing_title_without_ignoring_does_not_add_ignored_path() {
        let (db, path) = test_movie_db("snapshot_no_ignore");
        db.save_entry(&entry_input(Some("completed"), None, Some("Log")), &[])
            .unwrap();

        db.remove_media_items(&[1], false).unwrap();

        assert!(db.list_ignored_paths().unwrap().is_empty());
        let entries = db.list_all_entries(&empty_entries_query()).unwrap();
        assert_eq!(entries.len(), 1);
        assert!(!entries[0].media_exists);
        assert_eq!(entries[0].title, "Test Movie");

        drop(db);
        remove_db_files(&path);
    }

    #[test]
    fn delete_files_keeps_tracked_title_and_prunes_untracked_orphans() {
        // Tracked title: files removed, title and tracking stay.
        let (db, path) = test_movie_db("delete_files_tracked");
        db.conn
            .lock()
            .unwrap()
            .execute(
                "UPDATE media_items
                 SET track_status = 'completed', watch_status = 'completed',
                     tier = 'liked', is_favorite = 1
                 WHERE id = 1",
                [],
            )
            .unwrap();
        let paths = db.list_media_file_paths(&[1]).unwrap();
        db.finish_delete_media_files(&[1], &paths).unwrap();

        let detail = db.get_media_detail(1).unwrap();
        assert!(detail.files.is_empty());
        assert_eq!(detail.item.track_status, "completed");
        assert_eq!(detail.item.tier.as_deref(), Some("liked"));
        assert!(detail.item.is_favorite);

        // Clearing tracking afterwards prunes the fileless untracked title.
        db.clear_media_tracking(1).unwrap();
        assert!(db.get_media_detail(1).is_err());

        drop(db);
        remove_db_files(&path);

        // Untracked title: row pruned, diary entry survives detached.
        let (db, path) = test_movie_db("delete_files_untracked");
        db.save_entry(&entry_input(None, None, Some("Log")), &[])
            .unwrap();
        let paths = db.list_media_file_paths(&[1]).unwrap();
        db.finish_delete_media_files(&[1], &paths).unwrap();

        assert!(db.get_media_detail(1).is_err());
        let entries = db.list_all_entries(&empty_entries_query()).unwrap();
        assert_eq!(entries.len(), 1);
        assert!(!entries[0].media_exists);
        assert_eq!(entries[0].title, "Test Movie");

        drop(db);
        remove_db_files(&path);
    }

    #[test]
    fn untrack_clears_playback_progress_and_tracking_but_keeps_title_and_entries() {
        let (db, path) = test_show_db("untrack_reset");
        db.save_entry(&entry_input(Some("completed"), Some("A"), Some("Loved")), &[])
            .unwrap();
        db.save_playback_progress(1, 1, 1, 120_000, Some(2_400_000), 7)
            .unwrap();
        db.conn
            .lock()
            .unwrap()
            .execute(
                "UPDATE media_items
                 SET want_to_watch = 1, planned_priority = 'up_next', is_favorite = 1
                 WHERE id = 1",
                [],
            )
            .unwrap();
        assert!(query_i64(
            &db,
            "SELECT COUNT(*) FROM playback_progress WHERE media_item_id = 1"
        ) > 0);

        db.clear_media_tracking(1).unwrap();

        assert_eq!(
            query_i64(
                &db,
                "SELECT COUNT(*) FROM playback_progress WHERE media_item_id = 1"
            ),
            0
        );
        assert_eq!(
            query_i64(
                &db,
                "SELECT COUNT(*) FROM watched_episodes WHERE media_item_id = 1"
            ),
            0
        );
        assert_eq!(
            query_i64(
                &db,
                "SELECT COUNT(*) FROM media_files WHERE media_item_id = 1 AND watched != 0"
            ),
            0
        );

        let detail = db.get_media_detail(1).unwrap();
        assert_eq!(detail.item.track_status, "none");
        assert_eq!(detail.item.watch_status, "untracked");
        assert!(!detail.item.want_to_watch);
        assert!(detail.item.planned_priority.is_none());
        assert!(!detail.item.is_favorite);
        assert!(detail.item.tier.is_none());
        assert!(detail.item.paused.is_none());

        // Title and its diary entry both remain.
        let entries = db.list_all_entries(&empty_entries_query()).unwrap();
        assert_eq!(entries.len(), 1);
        assert!(entries[0].media_exists);
        assert_eq!(entries[0].body.as_deref(), Some("Loved"));

        drop(db);
        remove_db_files(&path);
    }

    #[test]
    fn ignored_paths_manager_lists_titles_and_unignores() {
        let (db, path) = test_movie_db("ignored_mgr");
        assert_eq!(
            db.list_media_file_paths(&[1]).unwrap(),
            vec!["C:/movies/movie.mp4".to_string()]
        );
        assert!(db.list_ignored_paths().unwrap().is_empty());

        // Keep Files -> ignored path carries the title name.
        db.remove_media_items(&[1], true).unwrap();
        assert!(db.list_media_file_paths(&[1]).unwrap().is_empty());
        let ignored = db.list_ignored_paths().unwrap();
        assert_eq!(ignored.len(), 1);
        assert_eq!(ignored[0].file_path, "C:/movies/movie.mp4");
        assert_eq!(ignored[0].file_name, "movie.mp4");
        assert_eq!(ignored[0].title.as_deref(), Some("Test Movie"));
        assert!(!ignored[0].created_at.is_empty());

        // Single un-ignore removes only that path.
        db.unignore_path("C:/movies/movie.mp4").unwrap();
        assert!(db.list_ignored_paths().unwrap().is_empty());

        // Per-file ignore stores the title too.
        {
            let conn = db.conn.lock().unwrap();
            conn.execute_batch(
                "INSERT INTO media_items (id, media_type, title, year, added_at)
                 VALUES (2, 'movie', 'Another Movie', 2021, '2026-01-01T00:00:00Z');
                 INSERT INTO media_files (media_item_id, file_path, file_name, added_at)
                 VALUES (2, 'D:/more/another.mkv', 'another.mkv', '2026-01-01T00:00:00Z');",
            )
            .unwrap();
        }
        let file_id = query_i64(&db, "SELECT MAX(id) FROM media_files");
        db.ignore_media_file(file_id).unwrap();
        let ignored = db.list_ignored_paths().unwrap();
        assert_eq!(ignored.len(), 1);
        assert_eq!(ignored[0].file_name, "another.mkv");
        assert_eq!(ignored[0].title.as_deref(), Some("Another Movie"));

        // Legacy/untitled rows show a null title but still un-ignore.
        {
            let conn = db.conn.lock().unwrap();
            conn.execute(
                "INSERT INTO ignored_paths (file_path, created_at, title)
                 VALUES ('E:/legacy/old.mp4', '2026-01-01T00:00:00Z', NULL)",
                [],
            )
            .unwrap();
        }
        assert_eq!(db.list_ignored_paths().unwrap().len(), 2);
        assert_eq!(db.unignore_all_paths().unwrap(), 2);
        assert!(db.list_ignored_paths().unwrap().is_empty());

        drop(db);
        remove_db_files(&path);
    }

    #[test]
    fn v3_provider_agnostic_migration_preserves_legacy_data_and_backs_up() {
        let dir = std::env::temp_dir().join(format!(
            "watchflow_v3_mig_{}_{}",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("watchflow.db");

        // Create a pre-v3 legacy DB with NOT NULL tmdb_id on want_to_download and an existing media_item
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(
                "
                CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                INSERT INTO settings (key, value) VALUES ('schema_v2_tracker_migrated', 'true');
                CREATE TABLE watched_folders (id INTEGER PRIMARY KEY AUTOINCREMENT, path TEXT NOT NULL UNIQUE, media_hint TEXT NOT NULL DEFAULT 'auto', created_at TEXT NOT NULL);
                CREATE TABLE media_items (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    tmdb_id INTEGER,
                    media_type TEXT NOT NULL,
                    title TEXT NOT NULL,
                    original_title TEXT,
                    year INTEGER,
                    overview TEXT,
                    director TEXT,
                    genres_json TEXT NOT NULL DEFAULT '[]',
                    keywords_json TEXT NOT NULL DEFAULT '[]',
                    cast_json TEXT NOT NULL DEFAULT '[]',
                    rating REAL,
                    runtime INTEGER,
                    poster_local_path TEXT,
                    backdrop_local_path TEXT,
                    watch_status TEXT NOT NULL DEFAULT 'untracked',
                    mood TEXT NOT NULL DEFAULT 'uncategorized',
                    mood_locked INTEGER NOT NULL DEFAULT 0,
                    last_watched_at TEXT,
                    added_at TEXT NOT NULL
                );
                INSERT INTO media_items (id, tmdb_id, media_type, title, year, added_at)
                VALUES (1, 278, 'movie', 'The Shawshank Redemption', 1994, '2026-01-01T00:00:00Z');
                CREATE TABLE want_to_download (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    tmdb_id INTEGER NOT NULL,
                    media_type TEXT NOT NULL,
                    title TEXT NOT NULL,
                    year INTEGER,
                    director TEXT,
                    genres_json TEXT NOT NULL DEFAULT '[]',
                    runtime INTEGER,
                    poster_local_path TEXT,
                    overview TEXT,
                    preferred_quality TEXT,
                    added_at TEXT NOT NULL,
                    is_available INTEGER NOT NULL DEFAULT 0,
                    available_at TEXT,
                    notified_read INTEGER NOT NULL DEFAULT 0,
                    notified_cleared INTEGER NOT NULL DEFAULT 0,
                    UNIQUE(tmdb_id, media_type)
                );
                INSERT INTO want_to_download (tmdb_id, media_type, title, year, added_at)
                VALUES (603, 'movie', 'The Matrix', 1999, '2026-01-01T00:00:00Z');
                ",
            )
            .unwrap();
        }

        let db = Database::init(path.clone()).unwrap();

        // Pre-v3 backup file must have been created
        assert!(dir.join("watchflow.db.bak-pre-v3").exists());

        // Legacy media_item preserved and findable via tmdb_id, then attachable with imdb_id
        let found_id = db.find_media_item_by_external_ids(None, Some(278), None, None, None, "movie");
        assert_eq!(found_id, Some(1));
        db.attach_external_ids(1, Some("tt0111161"), None, Some("tt0111161")).unwrap();
        assert_eq!(
            db.find_media_item_by_external_ids(Some("tt0111161"), None, None, None, None, "movie"),
            Some(1)
        );

        // Legacy want_to_download row preserved with external_key = 'tmdb:603'
        let mut wishlist = db.list_want_to_download().unwrap();
        assert_eq!(wishlist.len(), 1);
        assert_eq!(wishlist[0].tmdb_id, Some(603));
        assert_eq!(wishlist[0].external_key.as_deref(), Some("tmdb:603"));

        // New imdb-only want_to_download row (tmdb_id = None) succeeds
        db.upsert_want_to_download(&WantToDownloadItem {
            id: 0,
            tmdb_id: None,
            imdb_id: Some("tt0944947".to_string()),
            external_key: Some("imdb:tt0944947".to_string()),
            media_type: "tv".to_string(),
            title: "Game of Thrones".to_string(),
            year: Some(2011),
            director: None,
            genres: vec!["Drama".to_string()],
            runtime: Some(57),
            poster_local_path: None,
            overview: None,
            preferred_quality: None,
            added_at: String::new(),
            is_available: false,
            available_at: None,
            notified_read: false,
            notified_cleared: false,
            last_seen_season: None,
            last_seen_episode: None,
            latest_release_label: None,
            original_language: None,
            origin_country: vec![],
        })
        .unwrap();

        wishlist = db.list_want_to_download().unwrap();
        assert_eq!(wishlist.len(), 2);

        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn bidirectional_imdb_tmdb_lookup_prevents_duplicates() {
        let (db, path) = test_movie_db("bidir_crosswalk");

        // Case A: Added with TMDB ON (tmdb_id=27205 + imdb_id=tt1375666) -> looked up with TMDB OFF (imdb_id only)
        let id_a = db
            .ensure_discover_media_item(27205, "movie", "Inception", Some(2010), None)
            .unwrap();
        db.attach_external_ids(id_a, Some("tt1375666"), Some(27205), None)
            .unwrap();
        assert_eq!(
            db.find_media_item_by_external_ids(Some("tt1375666"), None, None, Some("Inception"), Some(2010), "movie"),
            Some(id_a)
        );

        // Case B: Added with TMDB OFF (imdb_id=tt0816692, tmdb_id=NULL) -> looked up with TMDB ON (tmdb_id=157336)
        let id_b = db
            .ensure_imported_media_item(None, Some("tt0816692"), "movie", "Interstellar", Some(2014), None)
            .unwrap();
        db.attach_external_ids(id_b, Some("tt0816692"), None, Some("tt0816692"))
            .unwrap();
        let matched = db.find_media_item_by_external_ids(
            Some("tt0816692"),
            Some(157336),
            None,
            Some("Interstellar"),
            Some(2014),
            "movie",
        );
        assert_eq!(matched, Some(id_b));
        db.attach_external_ids(id_b, Some("tt0816692"), Some(157336), None)
            .unwrap();
        assert_eq!(db.find_library_id_by_tmdb(157336, "movie"), Some(id_b));

        drop(db);
        remove_db_files(&path);
    }
}
