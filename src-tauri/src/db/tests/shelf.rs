use super::helpers::*;
use super::*;

// --- B5: home shelf, Next Episode picking, paused info, title bookmarks ---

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

    let items = db
        .list_media(&MediaQuery {
            include_untracked: Some(true),
            ..Default::default()
        })
        .unwrap();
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
