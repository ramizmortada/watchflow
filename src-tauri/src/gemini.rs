use crate::db::Database;
use crate::models::{AiChatMessage, AiChatResponse};
use serde_json::{json, Value};

pub async fn chat_with_library(
    db: &Database,
    messages: Vec<AiChatMessage>,
    scope: &str,        // "library" | "unwatched" | "open"
    media_filter: &str, // "all" | "movie" | "tv"
) -> Result<AiChatResponse, String> {
    let settings = db.get_settings()?;
    let api_key = settings.gemini_api_key.trim().to_string();
    if api_key.is_empty() {
        return Err("Gemini API key is not configured. Add it in Settings first.".to_string());
    }
    let model = if settings.gemini_model.trim().is_empty() {
        "gemini-3.5-flash-lite".to_string()
    } else {
        settings.gemini_model.trim().to_string()
    };

    let catalog = build_compact_catalog(db, scope, media_filter)?;

    let scope_instruction = match scope {
        "unwatched" => {
            "Only recommend titles from the user's library list below (which is already filtered to unwatched and Up Next titles). Never invent titles not in the list."
        }
        "open" => {
            "Prioritize titles from the user's library list below, and mention their [id] when recommending owned titles. If nothing in the library fits their mood well, you may also suggest outside titles (clearly noting they are not in the local library)."
        }
        _ => {
            "Only recommend titles from the user's library list below. Never invent titles not in the list."
        }
    };

    let system_prompt = format!(
        "You are Musubi Vault's AI Watch Advisor—a concise, knowledgeable film & TV curator helping the user pick what to watch based on their mood.\n\
         {scope_instruction}\n\
         When recommending titles from the library, include their exact numeric IDs in `recommended_ids` (up to 6 picks) so the app can display clickable cards for them.\n\
         Keep your `reply` warm, insightful, and concise (2–4 short paragraphs or bullet points).\n\n\
         USER LIBRARY:\n{catalog}"
    );

    let contents: Vec<Value> = messages
        .into_iter()
        .map(|m| {
            let role = if m.role == "model" { "model" } else { "user" };
            json!({
                "role": role,
                "parts": [{ "text": m.text }]
            })
        })
        .collect();

    let body = json!({
        "systemInstruction": {
            "parts": [{ "text": system_prompt }]
        },
        "contents": contents,
        "generationConfig": {
            "temperature": 0.7,
            "responseMimeType": "application/json",
            "responseSchema": {
                "type": "OBJECT",
                "properties": {
                    "reply": { "type": "STRING" },
                    "recommended_ids": {
                        "type": "ARRAY",
                        "items": { "type": "INTEGER" }
                    }
                },
                "required": ["reply", "recommended_ids"]
            }
        }
    });

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;

    let url_for_model = |m: &str| {
        format!(
            "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent",
            m
        )
    };

    // Build fallback chain so 503/429 demand spikes or 404 model retirements recover automatically
    let mut models_to_try = vec![model.clone()];
    for fallback in ["gemini-3.5-flash-lite", "gemini-3.5-flash"] {
        if !models_to_try.iter().any(|m| m == fallback) {
            models_to_try.push(fallback.to_string());
        }
    }

    let mut last_err = String::new();
    let mut raw_json_opt: Option<Value> = None;

    'outer: for m in &models_to_try {
        for attempt in 0..2 {
            let resp = client
                .post(url_for_model(m))
                .query(&[("key", api_key.as_str())])
                .json(&body)
                .send()
                .await;

            match resp {
                Ok(r) if r.status().is_success() => {
                    let parsed: Value = r
                        .json()
                        .await
                        .map_err(|e| format!("Failed to parse Gemini response: {}", e))?;
                    raw_json_opt = Some(parsed);
                    break 'outer;
                }
                Ok(r) => {
                    let status = r.status();
                    let err_text = r.text().await.unwrap_or_default();
                    last_err = format!("Gemini API error ({}): {}", status, err_text);
                    if status.as_u16() == 503 || status.as_u16() == 429 {
                        if attempt == 0 {
                            tokio::time::sleep(std::time::Duration::from_millis(800)).await;
                            continue;
                        }
                        break; // try next fallback model
                    } else if status.as_u16() == 404 {
                        break; // model retired/unavailable; try next fallback model
                    } else {
                        return Err(last_err);
                    }
                }
                Err(e) => {
                    last_err = format!("Gemini request failed: {}", e);
                    break;
                }
            }
        }
    }

    let raw_json = raw_json_opt.ok_or(last_err)?;

    let text = raw_json
        .get("candidates")
        .and_then(|c| c.get(0))
        .and_then(|c| c.get("content"))
        .and_then(|c| c.get("parts"))
        .and_then(|p| p.get(0))
        .and_then(|p| p.get("text"))
        .and_then(|t| t.as_str())
        .ok_or_else(|| "Gemini returned an empty response.".to_string())?;

    if let Ok(parsed) = serde_json::from_str::<AiChatResponse>(text) {
        return Ok(parsed);
    }

    Ok(AiChatResponse {
        reply: text.to_string(),
        recommended_ids: Vec::new(),
    })
}

fn build_compact_catalog(db: &Database, scope: &str, media_filter: &str) -> Result<String, String> {
    let conn = db.conn.lock().map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare(
            "SELECT id, media_type, title, year, director, genres_json, runtime, rating, watch_status
             FROM media_items
             ORDER BY added_at DESC
             LIMIT 1200",
        )
        .map_err(|e| e.to_string())?;

    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Option<i32>>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, Option<i32>>(6)?,
                row.get::<_, Option<f64>>(7)?,
                row.get::<_, String>(8)?,
            ))
        })
        .map_err(|e| e.to_string())?;

    let mut lines = Vec::new();
    for r in rows {
        let (id, media_type, title, year, director, genres_json, runtime, rating, status) =
            r.map_err(|e| e.to_string())?;

        if (media_filter == "movie" || media_filter == "tv") && media_type != media_filter {
            continue;
        }
        if scope == "unwatched"
            && status != "unwatched"
            && status != "plan_to_watch"
            && status != "untracked"
        {
            continue;
        }

        let genres: Vec<String> = serde_json::from_str(&genres_json).unwrap_or_default();
        let yr_str = year.map(|y| format!(" ({})", y)).unwrap_or_default();
        let dir_str = director
            .filter(|d| !d.is_empty())
            .map(|d| format!(" | Dir: {}", d))
            .unwrap_or_default();
        let gen_str = if genres.is_empty() {
            String::new()
        } else {
            format!(" | {}", genres.join(", "))
        };
        let rt_str = runtime.map(|m| format!(" | {}m", m)).unwrap_or_default();
        let rat_str = rating
            .map(|r| format!(" | ★{:.1}", r))
            .unwrap_or_default();

        lines.push(format!(
            "[id:{}] {}{} | {}{}{}{}{} | status:{}",
            id, title, yr_str, media_type, dir_str, gen_str, rt_str, rat_str, status
        ));
    }

    if lines.is_empty() {
        return Ok("(Library is currently empty)".to_string());
    }
    Ok(lines.join("\n"))
}
