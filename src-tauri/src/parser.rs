use regex::Regex;
use std::path::Path;
use std::sync::OnceLock;

#[derive(Debug, Clone, PartialEq)]
pub struct ParsedMedia {
    pub title: String,
    pub year: Option<i32>,
    pub season: Option<i32>,
    pub episode: Option<i32>,
    pub resolution: Option<String>,
    pub media_type: String, // "movie" | "tv"
}

fn sxx_exx_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)(?:^|[.\s_\-\[])s(\d{1,2})[.\s_\-]?e(\d{1,3})(?:[.\s_\-\]]|$)").unwrap()
    })
}

fn nxn_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)(?:^|[.\s_\-])(\d{1,2})x(\d{1,3})(?:[.\s_\-]|$)").unwrap())
}

fn ep_only_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)(?:^|[.\s_\-])(?:ep(?:isode)?|e)[.\s_\-]?(\d{1,3})(?:[.\s_\-]|$)")
            .unwrap()
    })
}

fn leading_num_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^(\d{1,3})(?:[.\s_\-]+|$)").unwrap())
}

fn year_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)(?:^|[.\s_\-\(\[])((?:19|20)\d{2})(?:[.\s_\-\)\]]|$)").unwrap()
    })
}

fn res_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)(2160p|4k|uhd|1080p|720p|480p)").unwrap())
}

fn junk_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)(?:\b|[-_])(2160p|4k|uhd|1080p|720p|480p|bluray|blu-ray|bdrip|brrip|webrip|web-dl|webdl|hdtv|dvdrip|remux|x264|x265|h264|h265|hevc|av1|aac|ac3|dts|atmos|truehd|10bit|hdr|hdr10|dv|remastered|extended|unrated|directors\.cut|proper|repack|cd\s*\d+|part[\s._-]*\d+|pt[\s._-]*\d+|disc[\s._-]*\d+)(?:\b|$)").unwrap()
    })
}

fn leading_site_prefix_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)^(?:\[[^\]]+\]\s*[-–—]?\s*|www\.[a-z0-9.-]+\.[a-z]{2,}\s*[-–—]?\s*)+")
            .unwrap()
    })
}

fn tv_folder_junk_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)(?:^|[.\s_-])(?:seasons?[\s._-]*\d{1,2}|s\d{1,2}|complete|mp4|mkv|avi)\b")
            .unwrap()
    })
}

fn season_folder_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)^(?:season|s|series|specials|extras|ova)[\s._-]*(\d{1,2})?$").unwrap()
    })
}

pub fn is_video_file(path: &Path) -> bool {
    let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
        return false;
    };
    matches!(
        ext.to_lowercase().as_str(),
        "mkv" | "mp4" | "avi" | "mov" | "m4v" | "wmv" | "webm"
    )
}

pub fn is_sample_or_trailer(path: &Path, size_bytes: u64) -> bool {
    let name = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();
    if name == "sample"
        || name.ends_with("-sample")
        || name.ends_with(".sample")
        || name.contains("trailer")
    {
        return true;
    }
    // Only skip tiny clips (< 5 MB) as samples; short TV episodes can be 10-25 MB.
    size_bytes > 0 && size_bytes < 5 * 1024 * 1024
}

pub fn detect_subtitles(video_path: &Path) -> bool {
    let Some(parent) = video_path.parent() else {
        return false;
    };
    let stem = video_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();

    let sub_exts = ["srt", "ass", "ssa", "sub", "vtt"];
    if let Ok(entries) = std::fs::read_dir(parent) {
        for entry in entries.flatten() {
            let p = entry.path();
            if let Some(ext) = p.extension().and_then(|e| e.to_str()) {
                if sub_exts.contains(&ext.to_lowercase().as_str()) {
                    let sub_stem = p
                        .file_stem()
                        .and_then(|s| s.to_str())
                        .unwrap_or("")
                        .to_lowercase();
                    if sub_stem.starts_with(&stem) || sub_stem == stem {
                        return true;
                    }
                }
            }
        }
    }
    false
}

pub fn parse_media_path(path: &Path, root_folder: &Path, folder_hint: &str) -> ParsedMedia {
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Unknown");

    let resolution = res_re().captures(stem).map(|c| {
        let r = c[1].to_uppercase();
        if r == "4K" || r == "UHD" || r == "2160P" {
            "4K".to_string()
        } else {
            r.to_lowercase()
        }
    });

    // If folder is explicitly marked as movies, never classify as TV
    if folder_hint == "movie" {
        let had_site_prefix = leading_site_prefix_re().is_match(stem);
        let (file_title, file_year) = extract_title_and_year(stem);

        // If the immediate parent folder is a dedicated movie folder (e.g. "Blow-Up (1966)" or
        // "Angel.Dust.1994.DVDRip.XviD-iLS"), prefer it when it contains a year or when the filename
        // has torrent site junk.
        if let Some(parent) = path.parent() {
            if parent != root_folder {
                if let Some(parent_name) = parent.file_name().and_then(|n| n.to_str()) {
                    let (dir_title, dir_year) = extract_title_and_year(parent_name);
                    if dir_year.is_some() || had_site_prefix {
                        return ParsedMedia {
                            title: dir_title,
                            year: dir_year.or(file_year),
                            season: None,
                            episode: None,
                            resolution,
                            media_type: "movie".to_string(),
                        };
                    }
                }
            }
        }

        return ParsedMedia {
            title: file_title,
            year: file_year,
            season: None,
            episode: None,
            resolution,
            media_type: "movie".to_string(),
        };
    }

    // Detect TV episode markers
    let mut season: Option<i32> = None;
    let mut episode: Option<i32> = None;
    let mut cut_index: Option<usize> = None;

    if let Some(caps) = sxx_exx_re().captures(stem) {
        season = caps.get(1).and_then(|m| m.as_str().parse().ok());
        episode = caps.get(2).and_then(|m| m.as_str().parse().ok());
        cut_index = caps.get(0).map(|m| m.start());
    } else if let Some(caps) = nxn_re().captures(stem) {
        season = caps.get(1).and_then(|m| m.as_str().parse().ok());
        episode = caps.get(2).and_then(|m| m.as_str().parse().ok());
        cut_index = caps.get(0).map(|m| m.start());
    } else if let Some(caps) = ep_only_re().captures(stem) {
        episode = caps.get(1).and_then(|m| m.as_str().parse().ok());
        cut_index = caps.get(0).map(|m| m.start());
    } else if folder_hint == "tv" {
        if let Some(caps) = leading_num_re().captures(stem) {
            episode = caps.get(1).and_then(|m| m.as_str().parse().ok());
            cut_index = Some(0);
        }
    }

    // Check parent folder for Season XX if season is still unknown
    if season.is_none() {
        if let Some(parent_name) = path
            .parent()
            .and_then(|p| p.file_name())
            .and_then(|n| n.to_str())
        {
            if let Some(caps) = season_folder_re().captures(parent_name) {
                season = caps.get(1).and_then(|m| m.as_str().parse().ok());
            }
        }
    }

    let is_tv = folder_hint == "tv" || season.is_some() || episode.is_some();
    let media_type = if is_tv { "tv" } else { "movie" }.to_string();

    if media_type == "tv" {
        if season.is_none() && episode.is_some() {
            season = Some(1);
        }

        // Prefer top-level show folder under root_folder, but if the episode filename itself
        // contains a more complete title that starts with/contains the folder name
        // (e.g. folder "Curb" vs file "Curb.Your.Enthusiasm.S01E01.mkv"), use the filename's title!
        let show_from_folder = infer_show_folder_name(path, root_folder);
        let file_prefix = match cut_index {
            Some(idx) if idx > 0 => Some(stem[..idx].to_string()),
            _ => None,
        };

        let raw_show = match (show_from_folder, file_prefix) {
            (Some(folder_title), Some(f_title)) => {
                let (ft, _) = extract_tv_show_title(&f_title);
                let (dt, _) = extract_tv_show_title(&folder_title);
                if !ft.is_empty()
                    && ft.len() > dt.len()
                    && ft.to_lowercase().contains(&dt.to_lowercase())
                {
                    f_title
                } else {
                    folder_title
                }
            }
            (Some(folder_title), None) => folder_title,
            (None, Some(f_title)) => f_title,
            (None, None) => stem.to_string(),
        };

        let (title, year) = extract_tv_show_title(&raw_show);
        return ParsedMedia {
            title,
            year,
            season,
            episode,
            resolution,
            media_type,
        };
    }

    let (title, year) = extract_title_and_year(stem);
    ParsedMedia {
        title,
        year,
        season: None,
        episode: None,
        resolution,
        media_type,
    }
}

fn infer_show_folder_name(file_path: &Path, root_folder: &Path) -> Option<String> {
    // Walk UP from the video file's immediate parent, skipping any "Season XX" / "Specials" folders.
    // This ensures deeply nested category subfolders (e.g. TV/Anime/Show Name/Season 1/ep.mkv)
    // resolve to "Show Name" rather than "Anime".
    let mut current = file_path.parent()?;
    while current != root_folder {
        let name = current.file_name()?.to_str()?;
        if !season_folder_re().is_match(name) {
            return Some(name.to_string());
        }
        current = current.parent()?;
    }
    None
}

fn extract_tv_show_title(raw: &str) -> (String, Option<i32>) {
    let mut working = raw.to_string();
    if let Some(m) = tv_folder_junk_re().find(&working) {
        if m.start() > 0 {
            working = working[..m.start()].to_string();
        }
    }
    extract_title_and_year(&working)
}

fn extract_title_and_year(raw: &str) -> (String, Option<i32>) {
    let mut working = leading_site_prefix_re().replace(raw.trim(), "").to_string();
    let mut year: Option<i32> = None;

    // Pick the last year match so titles starting with/containing a year (e.g. "1917 (2019)",
    // "Blade Runner 2049 (2017)") keep the year in the title and extract the real release year.
    let all_years: Vec<_> = year_re().captures_iter(&working).collect();
    if let Some(caps) = all_years.last() {
        year = caps.get(1).and_then(|m| m.as_str().parse().ok());
        if let Some(m) = caps.get(0) {
            if m.start() > 0 {
                working = working[..m.start()].to_string();
            }
        }
    }

    if let Some(m) = junk_re().find(&working) {
        if m.start() > 0 {
            working = working[..m.start()].to_string();
        }
    }

    let cleaned = clean_title(&working);
    let title = if cleaned.is_empty() {
        clean_title(raw)
    } else {
        cleaned
    };
    (title, year)
}

fn clean_title(raw: &str) -> String {
    let spaced = raw
        .replace('.', " ")
        .replace('_', " ")
        .replace(['[', ']', '(', ')'], " ");
    let trimmed = spaced.trim_matches(|c: char| c == '-' || c.is_whitespace());
    trimmed.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn parses_movie_with_year_and_resolution() {
        let root = PathBuf::from(r"D:\Movies");
        let p = PathBuf::from(r"D:\Movies\Inception.2010.1080p.BluRay.x264.mkv");
        let parsed = parse_media_path(&p, &root, "movie");
        assert_eq!(parsed.title, "Inception");
        assert_eq!(parsed.year, Some(2010));
        assert_eq!(parsed.resolution.as_deref(), Some("1080p"));
        assert_eq!(parsed.media_type, "movie");
    }

    #[test]
    fn parses_4k_movie_with_parentheses() {
        let root = PathBuf::from(r"D:\Movies");
        let p = PathBuf::from(r"D:\Movies\Dune Part Two (2024) 2160p WEB-DL.mkv");
        let parsed = parse_media_path(&p, &root, "movie");
        assert_eq!(parsed.title, "Dune Part Two");
        assert_eq!(parsed.year, Some(2024));
        assert_eq!(parsed.resolution.as_deref(), Some("4K"));
        assert_eq!(parsed.media_type, "movie");
    }

    #[test]
    fn parses_tv_episode_sxxexx() {
        let root = PathBuf::from(r"E:\Series");
        let p = PathBuf::from(r"E:\Series\Breaking.Bad.S02E05.720p.HDTV.mkv");
        let parsed = parse_media_path(&p, &root, "tv");
        assert_eq!(parsed.title, "Breaking Bad");
        assert_eq!(parsed.season, Some(2));
        assert_eq!(parsed.episode, Some(5));
        assert_eq!(parsed.resolution.as_deref(), Some("720p"));
        assert_eq!(parsed.media_type, "tv");
    }

    #[test]
    fn parses_nested_tv_episode_without_show_in_filename() {
        let root = PathBuf::from(r"E:\TV Shows");
        let p = PathBuf::from(r"E:\TV Shows\Severance (2022)\Season 01\03 - In Perpetuity.mkv");
        let parsed = parse_media_path(&p, &root, "tv");
        assert_eq!(parsed.title, "Severance");
        assert_eq!(parsed.year, Some(2022));
        assert_eq!(parsed.season, Some(1));
        assert_eq!(parsed.episode, Some(3));
        assert_eq!(parsed.media_type, "tv");
    }

    #[test]
    fn prefers_clean_movie_folder_over_noisy_filename() {
        let root = PathBuf::from(r"F:\00-Movies");
        let p = PathBuf::from(
            r"F:\00-Movies\0-Michelangelo Antonioni\Blow-Up (1966)\[ www.UsaBit.com ] - playnow-Blowup.1966.720p x264-1.mp4",
        );
        let parsed = parse_media_path(&p, &root, "movie");
        assert_eq!(parsed.title, "Blow-Up");
        assert_eq!(parsed.year, Some(1966));
        assert_eq!(parsed.resolution.as_deref(), Some("720p"));
        assert_eq!(parsed.media_type, "movie");
    }

    #[test]
    fn groups_multipart_movie_from_parent_folder() {
        let root = PathBuf::from(r"F:\00-Movies");
        let p1 = PathBuf::from(
            r"F:\00-Movies\00-next\Angel.Dust.1994.DVDRip.XviD-iLS\ils-angeldust-cd1.avi",
        );
        let p2 = PathBuf::from(
            r"F:\00-Movies\00-next\Angel.Dust.1994.DVDRip.XviD-iLS\ils-angeldust-cd2.avi",
        );
        let parsed1 = parse_media_path(&p1, &root, "movie");
        let parsed2 = parse_media_path(&p2, &root, "movie");
        assert_eq!(parsed1.title, "Angel Dust");
        assert_eq!(parsed1.year, Some(1994));
        assert_eq!(parsed1.title, parsed2.title);
        assert_eq!(parsed1.year, parsed2.year);
    }

    #[test]
    fn resolves_deeply_nested_tv_show_folder_not_category_folder() {
        let root = PathBuf::from(r"E:\TV Shows");
        let p = PathBuf::from(
            r"E:\TV Shows\00-Anime\Attack on Titan (2013)\Season 01\01 - To You.mkv",
        );
        let parsed = parse_media_path(&p, &root, "tv");
        assert_eq!(parsed.title, "Attack on Titan");
        assert_eq!(parsed.year, Some(2013));
        assert_eq!(parsed.season, Some(1));
        assert_eq!(parsed.episode, Some(1));
        assert_eq!(parsed.media_type, "tv");
    }

    #[test]
    fn groups_two_part_movie_files_without_year_in_folder() {
        let root = PathBuf::from(r"F:\Movies");
        let p1 = PathBuf::from(r"F:\Movies\The Godfather\The.Godfather-pt1.1080p.mkv");
        let p2 = PathBuf::from(r"F:\Movies\The Godfather\The.Godfather-pt2.1080p.mkv");
        let parsed1 = parse_media_path(&p1, &root, "movie");
        let parsed2 = parse_media_path(&p2, &root, "movie");
        assert_eq!(parsed1.title, "The Godfather");
        assert_eq!(parsed2.title, "The Godfather");
    }

    #[test]
    fn handles_extras_folder_without_season_number_no_panic() {
        let root = PathBuf::from(r"E:\TV Shows");
        let p = PathBuf::from(r"E:\TV Shows\Show Name\Extras\Behind the Scenes.mkv");
        let parsed = parse_media_path(&p, &root, "tv");
        assert_eq!(parsed.title, "Show Name");
        assert_eq!(parsed.season, None);
        assert_eq!(parsed.media_type, "tv");
    }

    #[test]
    fn handles_season_pack_folders_and_abbreviated_show_folder() {
        let root = PathBuf::from(r"F:\00-TV");

        let curb = parse_media_path(
            &PathBuf::from(r"F:\00-TV\0-Watched\Curb\Curb.Your.Enthusiasm.S01E01.720p.mkv"),
            &root,
            "tv",
        );
        assert_eq!(curb.title, "Curb Your Enthusiasm");

        let bm = parse_media_path(
            &PathBuf::from(r"F:\00-TV\0-Watched\Black.Mirror.S07.1080p.WEBRip.10bit.DDP5.1.x265-HODL\Black.Mirror.S07E01.mkv"),
            &root,
            "tv",
        );
        assert_eq!(bm.title, "Black Mirror");

        let sev1 = parse_media_path(
            &PathBuf::from(r"F:\00-TV\0-Watched\Severance.S01.COMPLETE.720p.ATVP.WEBRip.x264-GalaxyTV[TGx]\Severance.S01E01.mkv"),
            &root,
            "tv",
        );
        let sev2 = parse_media_path(
            &PathBuf::from(r"F:\00-TV\0-Watched\Severance Season 2 Mp4 1080p\Severance.S02E01.mp4"),
            &root,
            "tv",
        );
        assert_eq!(sev1.title, "Severance");
        assert_eq!(sev2.title, "Severance");

        let reh = parse_media_path(
            &PathBuf::from(r"F:\00-TV\0-Watched\The.Rehearsal.S01.1080p.WEBRip.x265[eztv.re]\The.Rehearsal.S01E01.mkv"),
            &root,
            "tv",
        );
        assert_eq!(reh.title, "The Rehearsal");

        let curb_pack = parse_media_path(
            &PathBuf::from(
                r"F:\00-TV\0-Watched\Curb\Curb Your Enthusiasm Season 1, 2, 3, 4, 5, 6, 7 & 8 + Extras DVDRip TSV\Season 1\Curb.S01E02.avi",
            ),
            &root,
            "tv",
        );
        assert_eq!(curb_pack.title, "Curb Your Enthusiasm");
    }
}
