//! Tauri commands for people & credits.

use crate::models::{
    CreateCustomTitleInput, CreditInput, DuplicateTitleMatch, MediaCredit, Person, PersonSummary,
    UpdateMediaDetailsInput,
};
use crate::AppState;
use tauri::State;

#[tauri::command]
pub(crate) fn create_custom_title(
    state: State<AppState>,
    input: CreateCustomTitleInput,
) -> Result<i64, String> {
    state.db.create_custom_title(&input)
}

#[tauri::command]
pub(crate) fn update_media_details(
    state: State<AppState>,
    media_id: i64,
    input: UpdateMediaDetailsInput,
) -> Result<(), String> {
    state.db.update_media_details(media_id, &input)
}

#[tauri::command]
pub(crate) fn delete_custom_title(state: State<AppState>, media_id: i64) -> Result<(), String> {
    state.db.delete_custom_title(media_id)
}

#[tauri::command]
pub(crate) fn find_duplicate_titles(
    state: State<AppState>,
    title: String,
    media_type: String,
    year: Option<i32>,
    exclude_media_id: Option<i64>,
) -> Result<Vec<DuplicateTitleMatch>, String> {
    state
        .db
        .find_duplicate_titles(&title, &media_type, year, exclude_media_id)
}

#[tauri::command]
pub(crate) fn save_media_credits(
    state: State<AppState>,
    media_id: i64,
    credits: Vec<CreditInput>,
) -> Result<Vec<MediaCredit>, String> {
    state.db.replace_media_credits(media_id, &credits)?;
    state.db.get_media_credits(media_id)
}

#[tauri::command]
pub(crate) fn search_local_people(
    state: State<AppState>,
    query: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<PersonSummary>, String> {
    state
        .db
        .list_people_with_counts(query.as_deref(), limit)
}

#[tauri::command]
pub(crate) fn get_person(state: State<AppState>, person_id: i64) -> Result<Person, String> {
    state.db.get_person(person_id)
}

#[tauri::command]
pub(crate) fn create_person(
    state: State<AppState>,
    name: String,
    biography: Option<String>,
    tmdb_person_id: Option<i64>,
) -> Result<Person, String> {
    state
        .db
        .create_person(&name, biography.as_deref(), tmdb_person_id)
}

#[tauri::command]
pub(crate) fn update_person(
    state: State<AppState>,
    person_id: i64,
    name: String,
    biography: Option<String>,
) -> Result<Person, String> {
    state
        .db
        .update_person(person_id, &name, biography.as_deref())
}

#[tauri::command]
pub(crate) fn link_person(
    state: State<AppState>,
    person_id: Option<i64>,
    name: Option<String>,
    tmdb_person_id: i64,
) -> Result<Person, String> {
    state
        .db
        .link_person(person_id, name.as_deref(), tmdb_person_id)
}

#[tauri::command]
pub(crate) fn unlink_person_tmdb(
    state: State<AppState>,
    person_id: i64,
) -> Result<Person, String> {
    state.db.unlink_person_tmdb(person_id)
}

#[tauri::command]
pub(crate) fn delete_person(state: State<AppState>, person_id: i64) -> Result<(), String> {
    state.db.delete_person(person_id)
}

#[tauri::command]
pub(crate) fn list_library_people(
    state: State<AppState>,
) -> Result<Vec<PersonSummary>, String> {
    state.db.list_library_people()
}
