use crate::models::*;
use crate::AppState;
use crate::gemini;
use tauri::State;

#[tauri::command]
pub(crate) async fn chat_with_ai(
    state: State<'_, AppState>,
    messages: Vec<AiChatMessage>,
    statuses: Vec<String>,
    allow_outside: bool,
    media_filter: String,
) -> Result<AiChatResponse, String> {
    tokio::select! {
        _ = state.ai_cancel.notified() => Err("Cancelled".to_string()),
        res = gemini::chat_with_library(&state.db, messages, &statuses, allow_outside, &media_filter) => res,
    }
}

#[tauri::command]
pub(crate) fn cancel_ai_chat(state: State<AppState>) -> Result<(), String> {
    state.ai_cancel.notify_waiters();
    Ok(())
}
