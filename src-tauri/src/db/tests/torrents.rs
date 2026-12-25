use super::helpers::*;

#[test]
fn torrent_added_on_persists_and_ignores_case() {
    let (db, path) = test_show_db("torrent-added");
    {
        assert_eq!(db.get_torrent_added_on("ABCD").unwrap(), None);
        db.set_torrent_added_on("ABCD", 1_700_000_000).unwrap();
        // A second write must not overwrite the original add time.
        db.set_torrent_added_on("abcd", 1_800_000_000).unwrap();
        assert_eq!(
            db.get_torrent_added_on("abcd").unwrap(),
            Some(1_700_000_000)
        );
        assert_eq!(
            db.get_torrent_added_on("ABCD").unwrap(),
            Some(1_700_000_000)
        );
        db.delete_torrent_added_on("abcd").unwrap();
        assert_eq!(db.get_torrent_added_on("ABCD").unwrap(), None);
    }
    remove_db_files(&path);
}
