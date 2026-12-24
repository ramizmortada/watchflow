use crate::AppState;
use crate::models;
use tauri::State;

#[tauri::command]
pub(crate) fn list_all_tags(state: State<AppState>) -> Result<Vec<models::TagSummary>, String> {
    state.db.list_all_tags()
}

#[tauri::command]
pub(crate) fn rename_tag(
    state: State<AppState>,
    old_tag: String,
    new_tag: String,
) -> Result<(), String> {
    state.db.rename_tag(&old_tag, &new_tag)
}

#[tauri::command]
pub(crate) fn delete_tag(state: State<AppState>, tag: String) -> Result<(), String> {
    state.db.delete_tag(&tag)
}
