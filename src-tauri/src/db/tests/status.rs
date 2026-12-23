use super::helpers::*;
use super::*;

// --- B3: status transitions, backfill, clear and undo (plan §1.2.1) ---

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
