use crate::AppState;
use crate::models;
use crate::tmdb;
use tauri::State;

#[tauri::command]
pub(crate) fn list_custom_lists(state: State<AppState>) -> Result<Vec<models::CustomListSummary>, String> {
    state.db.list_custom_lists()
}

#[tauri::command]
pub(crate) fn get_custom_list_detail(
    state: State<AppState>,
    list_id: i64,
) -> Result<models::CustomListDetail, String> {
    state.db.get_custom_list_detail(list_id)
}

#[tauri::command]
pub(crate) fn create_custom_list(
    state: State<AppState>,
    name: String,
    description: Option<String>,
    tags: Option<Vec<String>>,
    list_mode: String,
    list_type: Option<String>,
) -> Result<models::CustomListSummary, String> {
    state.db.create_custom_list(
        &name,
        description.as_deref(),
        tags.as_deref(),
        &list_mode,
        list_type.as_deref().unwrap_or("media"),
    )
}

#[tauri::command]
pub(crate) fn update_custom_list(
    state: State<AppState>,
    list_id: i64,
    name: String,
    description: Option<String>,
    tags: Option<Vec<String>>,
    list_mode: String,
    default_view_mode: Option<String>,
    default_group_by: Option<String>,
) -> Result<models::CustomListSummary, String> {
    state.db.update_custom_list(
        list_id,
        &name,
        description.as_deref(),
        tags.as_deref(),
        &list_mode,
        default_view_mode.as_deref(),
        default_group_by.as_deref(),
    )
}

#[tauri::command]
pub(crate) fn delete_custom_list(state: State<AppState>, list_id: i64) -> Result<(), String> {
    state.db.delete_custom_list(list_id)
}

#[tauri::command]
pub(crate) fn bulk_delete_custom_lists(
    state: State<AppState>,
    list_ids: Vec<i64>,
) -> Result<usize, String> {
    state.db.bulk_delete_custom_lists(&list_ids)
}

#[tauri::command]
pub(crate) fn bulk_update_custom_list_mode(
    state: State<AppState>,
    list_ids: Vec<i64>,
    list_mode: String,
) -> Result<usize, String> {
    state.db.bulk_update_custom_list_mode(&list_ids, &list_mode)
}

#[tauri::command]
pub(crate) fn duplicate_custom_list(
    state: State<AppState>,
    list_id: i64,
    new_name: Option<String>,
) -> Result<models::CustomListSummary, String> {
    state
        .db
        .duplicate_custom_list(list_id, new_name.as_deref())
}

#[tauri::command]
pub(crate) async fn add_items_to_list(
    state: State<'_, AppState>,
    list_id: i64,
    items: Vec<models::ListMediaInput>,
) -> Result<usize, String> {
    let settings = state.db.get_settings()?;
    let tmdb_key = settings.effective_tmdb_api_key();
    let mut resolved = Vec::with_capacity(items.len());

    for item in items {
        let media_id = if let Some(mid) = item.media_item_id {
            mid
        } else if let Some(tmdb_id) = item.tmdb_id {
            let mtype = item.media_type.as_deref().unwrap_or("movie");
            let title = item.title.as_deref().unwrap_or("Untitled");
            let mid = state.db.ensure_discover_media_item(
                tmdb_id,
                mtype,
                title,
                item.year,
                item.overview.as_deref(),
            )?;
            let needs_enrich = state
                .db
                .get_media_detail(mid)
                .map(|d| {
                    d.item.poster_local_path.is_none()
                        || (mtype == "tv" && d.item.total_episodes_meta.is_none())
                })
                .unwrap_or(false)
                && !state.db.is_manual_metadata(mid);
            if needs_enrich {
                let _ = tmdb::apply_tmdb_match(
                    &state.db,
                    &state.cache_dir,
                    tmdb_key,
                    mid,
                    tmdb_id,
                    mtype,
                )
                .await;
            }
            mid
        } else {
            continue;
        };
        resolved.push((media_id, item.notes, item.tier, item.sort_order));
    }

    state.db.add_media_ids_to_list(list_id, &resolved)
}

#[tauri::command]
pub(crate) fn remove_items_from_list(
    state: State<AppState>,
    list_id: i64,
    media_item_ids: Vec<i64>,
) -> Result<usize, String> {
    state.db.remove_items_from_list(list_id, &media_item_ids)
}

#[tauri::command]
pub(crate) fn update_list_item(
    state: State<AppState>,
    list_id: i64,
    media_item_id: i64,
    notes: Option<String>,
    tier: Option<String>,
    clear_tier: Option<bool>,
) -> Result<(), String> {
    state.db.update_list_item(
        list_id,
        media_item_id,
        notes,
        tier,
        clear_tier.unwrap_or(false),
    )
}

#[tauri::command]
pub(crate) fn reorder_list_items(
    state: State<AppState>,
    list_id: i64,
    ordered_media_item_ids: Vec<i64>,
) -> Result<(), String> {
    state
        .db
        .reorder_list_items(list_id, &ordered_media_item_ids)
}

#[tauri::command]
pub(crate) fn bulk_set_list_item_tier(
    state: State<AppState>,
    list_id: i64,
    media_item_ids: Vec<i64>,
    tier: Option<String>,
) -> Result<usize, String> {
    state
        .db
        .bulk_set_list_item_tier(list_id, &media_item_ids, tier.as_deref())
}

#[tauri::command]
pub(crate) fn get_lists_for_media(
    state: State<AppState>,
    media_item_ids: Vec<i64>,
) -> Result<Vec<models::ListMembershipInfo>, String> {
    state.db.get_lists_for_media(&media_item_ids)
}

#[tauri::command]
pub(crate) fn add_people_to_list(
    state: State<AppState>,
    list_id: i64,
    people: Vec<models::ListPersonInput>,
) -> Result<usize, String> {
    state.db.add_people_to_list(list_id, &people)
}

#[tauri::command]
pub(crate) fn remove_people_from_list(
    state: State<AppState>,
    list_id: i64,
    person_row_ids: Vec<i64>,
) -> Result<usize, String> {
    state.db.remove_people_from_list(list_id, &person_row_ids)
}

#[tauri::command]
pub(crate) fn update_list_person(
    state: State<AppState>,
    list_id: i64,
    person_row_id: i64,
    notes: Option<String>,
    tier: Option<String>,
    clear_tier: Option<bool>,
) -> Result<(), String> {
    state.db.update_list_person(
        list_id,
        person_row_id,
        notes,
        tier,
        clear_tier.unwrap_or(false),
    )
}

#[tauri::command]
pub(crate) fn reorder_list_people(
    state: State<AppState>,
    list_id: i64,
    ordered_person_row_ids: Vec<i64>,
) -> Result<(), String> {
    state
        .db
        .reorder_list_people(list_id, &ordered_person_row_ids)
}

#[tauri::command]
pub(crate) fn bulk_set_list_person_tier(
    state: State<AppState>,
    list_id: i64,
    person_row_ids: Vec<i64>,
    tier: Option<String>,
) -> Result<usize, String> {
    state
        .db
        .bulk_set_list_person_tier(list_id, &person_row_ids, tier.as_deref())
}

#[tauri::command]
pub(crate) fn get_library_stats(
    state: State<AppState>,
    media_type: Option<String>,
    timeframe: Option<String>,
    mode: Option<String>,
) -> Result<models::LibraryStats, String> {
    state.db.get_library_stats(
        media_type.as_deref(),
        timeframe.as_deref(),
        mode.as_deref(),
    )
}
