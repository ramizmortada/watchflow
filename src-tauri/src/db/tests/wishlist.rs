use super::helpers::*;
use super::*;

fn insert_wishlist(
    db: &Database,
    tmdb_id: Option<i64>,
    external_key: &str,
    media_type: &str,
    title: &str,
) {
    let conn = db.conn.lock().unwrap();
    conn.execute(
        "INSERT INTO want_to_download (tmdb_id, external_key, media_type, title, added_at)
         VALUES (?1, ?2, ?3, ?4, '2026-01-01T00:00:00Z')",
        params![tmdb_id, external_key, media_type, title],
    )
    .unwrap();
}

fn wishlist_row<'a>(
    rows: &'a [WantToDownloadItem],
    key: &str,
    media_type: &str,
) -> &'a WantToDownloadItem {
    rows.iter()
        .find(|r| r.external_key.as_deref() == Some(key) && r.media_type == media_type)
        .unwrap_or_else(|| panic!("missing wishlist row {key} {media_type}"))
}

fn director_credit(name: &str) -> CreditInput {
    CreditInput {
        person_id: None,
        unlink_tmdb: false,
        tmdb_person_id: None,
        name: Some(name.to_string()),
        credit_type: "crew".to_string(),
        department: "Directing".to_string(),
        job: "Director".to_string(),
        character: None,
        position: Some(0),
    }
}

#[test]
fn local_media_external_key_round_trips() {
    use crate::db::wishlist::{
        local_media_external_key, local_media_id_from_external_key,
    };
    assert_eq!(local_media_external_key(7), "media:7");
    assert_eq!(
        local_media_id_from_external_key(Some("media:7")),
        Some(7)
    );
    assert_eq!(
        local_media_id_from_external_key(Some(" media:12 ")),
        Some(12)
    );
    assert_eq!(local_media_id_from_external_key(Some("media:0")), None);
    assert_eq!(local_media_id_from_external_key(Some("media:abc")), None);
    assert_eq!(local_media_id_from_external_key(Some("tmdb:7")), None);
    assert_eq!(local_media_id_from_external_key(None), None);
}

#[test]
fn remove_want_to_download_by_key_only_removes_that_row() {
    let path = temp_db_path("wishlist_remove_by_key");
    let db = Database::init(path.clone()).unwrap();
    insert_wishlist(&db, Some(100), "tmdb:100", "movie", "Tmdb Film");
    insert_wishlist(&db, None, "media:7", "movie", "Local Film");
    insert_wishlist(&db, None, "media:8", "movie", "Other Local");
    insert_wishlist(&db, None, "media:7", "tv", "Local Show");

    db.remove_want_to_download_by_key("media:7", "movie").unwrap();

    assert!(!db.is_in_want_to_download_by_key("media:7", "movie"));
    assert!(db.is_in_want_to_download_by_key("media:7", "tv"));
    assert!(db.is_in_want_to_download_by_key("media:8", "movie"));
    assert!(db.is_in_want_to_download(100, "movie"));
    let rows = db.list_want_to_download().unwrap();
    assert_eq!(rows.len(), 3);
    drop(db);
    remove_db_files(&path);
}

#[test]
fn availability_by_key_updates_only_local_row() {
    let path = temp_db_path("wishlist_availability_by_key");
    let db = Database::init(path.clone()).unwrap();
    insert_wishlist(&db, Some(100), "tmdb:100", "movie", "Tmdb Film");
    insert_wishlist(&db, None, "media:7", "movie", "Local Film");

    db.set_want_to_download_availability_by_key("media:7", "movie", true, false)
        .unwrap();
    let rows = db.list_want_to_download().unwrap();
    let local = wishlist_row(&rows, "media:7", "movie");
    let tmdb = wishlist_row(&rows, "tmdb:100", "movie");
    assert!(local.is_available);
    assert!(local.available_at.is_some());
    assert!(!local.notified_read);
    assert!(!local.notified_cleared);
    assert!(!tmdb.is_available);
    assert!(tmdb.available_at.is_none());

    // Becoming unavailable again resets only the local row.
    db.set_want_to_download_availability_by_key("media:7", "movie", false, false)
        .unwrap();
    let rows = db.list_want_to_download().unwrap();
    let local = wishlist_row(&rows, "media:7", "movie");
    assert!(!local.is_available);
    assert!(local.available_at.is_none());
    assert!(!local.notified_read);
    assert!(!local.notified_cleared);
    drop(db);
    remove_db_files(&path);
}

#[test]
fn tv_progress_by_key_updates_only_local_row() {
    let path = temp_db_path("wishlist_tv_progress_by_key");
    let db = Database::init(path.clone()).unwrap();
    insert_wishlist(&db, Some(50), "tmdb:50", "tv", "Tmdb Show");
    insert_wishlist(&db, None, "media:7", "tv", "Local Show");

    db.set_want_to_download_tv_progress_by_key("media:7", "tv", 1, 2, "S1E2", false)
        .unwrap();
    let rows = db.list_want_to_download().unwrap();
    let local = wishlist_row(&rows, "media:7", "tv");
    let tmdb = wishlist_row(&rows, "tmdb:50", "tv");
    assert!(local.is_available);
    assert_eq!(local.last_seen_season, Some(1));
    assert_eq!(local.last_seen_episode, Some(2));
    assert_eq!(local.latest_release_label.as_deref(), Some("S1E2"));
    assert!(!local.notified_read);
    assert!(!tmdb.is_available);
    assert_eq!(tmdb.last_seen_season, None);
    assert_eq!(tmdb.last_seen_episode, None);
    assert_eq!(tmdb.latest_release_label, None);

    // Older episode keeps the newer progress marker.
    db.set_want_to_download_tv_progress_by_key("media:7", "tv", 1, 1, "S1E1", false)
        .unwrap();
    let rows = db.list_want_to_download().unwrap();
    let local = wishlist_row(&rows, "media:7", "tv");
    assert_eq!(local.last_seen_season, Some(1));
    assert_eq!(local.last_seen_episode, Some(2));
    assert_eq!(local.latest_release_label.as_deref(), Some("S1E2"));

    // Marking read via the key flips only that row.
    db.set_want_to_download_tv_progress_by_key("media:7", "tv", 1, 2, "S1E2", true)
        .unwrap();
    let rows = db.list_want_to_download().unwrap();
    assert!(wishlist_row(&rows, "media:7", "tv").notified_read);
    assert!(!wishlist_row(&rows, "tmdb:50", "tv").notified_read);
    drop(db);
    remove_db_files(&path);
}

#[test]
fn notification_read_and_clear_by_external_key_targets_only_that_row() {
    let path = temp_db_path("wishlist_notify_by_key");
    let db = Database::init(path.clone()).unwrap();
    insert_wishlist(&db, Some(100), "tmdb:100", "movie", "Tmdb Film");
    insert_wishlist(&db, None, "media:7", "movie", "Local Film");
    insert_wishlist(&db, None, "media:8", "movie", "Other Local");
    db.set_want_to_download_availability(100, "movie", true, false)
        .unwrap();
    db.set_want_to_download_availability_by_key("media:7", "movie", true, false)
        .unwrap();
    db.set_want_to_download_availability_by_key("media:8", "movie", true, false)
        .unwrap();

    db.mark_wishlist_notification_read(None, Some("media:7"), Some("movie"))
        .unwrap();
    let rows = db.list_want_to_download().unwrap();
    assert!(wishlist_row(&rows, "media:7", "movie").notified_read);
    assert!(!wishlist_row(&rows, "media:8", "movie").notified_read);
    assert!(!wishlist_row(&rows, "tmdb:100", "movie").notified_read);

    db.clear_want_to_download_notification(None, Some("media:7"), Some("movie"))
        .unwrap();
    let rows = db.list_want_to_download().unwrap();
    let local = wishlist_row(&rows, "media:7", "movie");
    assert!(local.notified_cleared);
    assert!(local.notified_read);
    assert!(!wishlist_row(&rows, "media:8", "movie").notified_cleared);
    assert!(!wishlist_row(&rows, "tmdb:100", "movie").notified_cleared);

    // TMDB-keyed targeting still works.
    db.mark_wishlist_notification_read(Some(100), None, Some("movie"))
        .unwrap();
    let rows = db.list_want_to_download().unwrap();
    assert!(wishlist_row(&rows, "tmdb:100", "movie").notified_read);
    assert!(!wishlist_row(&rows, "media:8", "movie").notified_read);

    // Mark-all covers the remaining available row.
    db.mark_wishlist_notification_read(None, None, None)
        .unwrap();
    let rows = db.list_want_to_download().unwrap();
    assert!(wishlist_row(&rows, "media:8", "movie").notified_read);
    drop(db);
    remove_db_files(&path);
}

#[test]
fn person_library_items_reports_local_wishlist_row() {
    let path = temp_db_path("wishlist_person_local");
    let db = Database::init(path.clone()).unwrap();
    let (notifying, plain) = {
        let conn = db.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO media_items (media_type, title, year, added_at)
             VALUES ('movie', 'Notifying Custom', 2024, '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        let notifying = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO media_items (media_type, title, year, added_at)
             VALUES ('movie', 'Plain Custom', 2025, '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        let plain = conn.last_insert_rowid();
        (notifying, plain)
    };
    db.replace_media_credits(notifying, &[director_credit("Joel Haver")])
        .unwrap();
    db.replace_media_credits(plain, &[director_credit("Joel Haver")])
        .unwrap();
    insert_wishlist(
        &db,
        None,
        &crate::db::wishlist::local_media_external_key(notifying),
        "movie",
        "Notifying Custom",
    );

    let joel = db.find_person_by_name("joel haver").unwrap().unwrap();
    let items = db.person_library_items(joel.id).unwrap();
    assert_eq!(items.len(), 2);
    let notifying_item = items
        .iter()
        .find(|i| i.item.in_library_id == Some(notifying))
        .unwrap();
    let plain_item = items
        .iter()
        .find(|i| i.item.in_library_id == Some(plain))
        .unwrap();
    assert!(notifying_item.item.in_wishlist);
    assert!(!plain_item.item.in_wishlist);
    drop(db);
    remove_db_files(&path);
}
