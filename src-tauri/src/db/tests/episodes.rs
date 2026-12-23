use super::helpers::*;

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
