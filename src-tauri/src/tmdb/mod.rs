mod backfill;
mod details;
mod discover;
mod people;
mod posters;
mod search;
mod shared;
mod tv;

pub use shared::has_tmdb_key_or_proxy;
pub(crate) use shared::cached_tmdb_json;

#[allow(unused_imports)]
pub use backfill::{
    backfill_language_country, backfill_missing_keywords, fetch_title_facets,
};
#[allow(unused_imports)]
pub use details::{
    fetch_title_detail, fetch_title_trailer, find_movie_id_by_imdb, get_imdb_id,
    get_title_metadata,
};
#[allow(unused_imports)]
pub use discover::discover_search;
#[allow(unused_imports)]
pub use people::{
    fetch_director_avatars, fetch_person_avatars_by_tmdb_ids, fetch_person_filmography,
    fetch_person_profile_by_tmdb_id, search_tmdb_people,
};
#[allow(unused_imports)]
pub use posters::{
    get_tmdb_posters, set_custom_poster, set_media_poster_from_file, set_media_poster_from_url,
};
#[allow(unused_imports)]
pub use search::{
    apply_tmdb_match, enrich_media_item, fetch_torrent_tmdb_match, search_candidates,
    search_candidates_cached,
};
#[allow(unused_imports)]
pub use tv::{
    fetch_tv_season_episodes, fetch_tv_seasons, resolve_show_episodes, resolve_tmdb_episodes,
};
