use crate::db::Database;
use crate::models::{AiChatMessage, AiChatResponse, AiMoodSuggestion};
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::Emitter;

fn build_models_to_try(configured: &str) -> Vec<String> {
    let model = if configured.trim().is_empty() {
        "gemini-3.5-flash-lite".to_string()
    } else {
        configured.trim().to_string()
    };
    let mut models_to_try = vec![model];
    for fallback in ["gemini-3.5-flash-lite", "gemini-3.5-flash"] {
        if !models_to_try.iter().any(|m| m == fallback) {
            models_to_try.push(fallback.to_string());
        }
    }
    models_to_try
}

async fn call_gemini_json(
    app: Option<&tauri::AppHandle>,
    client: &reqwest::Client,
    api_key: &str,
    models_to_try: &[String],
    body: &Value,
    progress_base: Option<(usize, usize)>,
) -> Result<String, String> {
    let url_for_model = |m: &str| {
        format!(
            "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent",
            m
        )
    };

    let mut last_err = String::new();
    let mut raw_json_opt: Option<Value> = None;

    'outer: for m in models_to_try {
        for attempt in 0..2 {
            if let (Some(app), Some((current, total))) = (app, progress_base) {
                let msg = if attempt == 0 {
                    "Reviewing your titles...".to_string()
                } else {
                    "Taking a second look...".to_string()
                };
                let _ = app.emit(
                    "ai-mood-progress",
                    json!({
                        "current": current,
                        "total": total,
                        "message": msg
                    }),
                );
            }

            let resp = client
                .post(url_for_model(m))
                .query(&[("key", api_key)])
                .json(body)
                .send()
                .await;

            match resp {
                Ok(r) if r.status().is_success() => {
                    if let (Some(app), Some((current, total))) = (app, progress_base) {
                        let _ = app.emit(
                            "ai-mood-progress",
                            json!({
                                "current": current,
                                "total": total,
                                "message": "Wrapping up the suggestions..."
                            }),
                        );
                    }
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
                    last_err = format!("Gemini API error ({} on {}): {}", status, m, err_text);
                    if status.as_u16() == 503 || status.as_u16() == 429 {
                        if attempt == 0 {
                            tokio::time::sleep(std::time::Duration::from_millis(800)).await;
                            continue;
                        }
                        break;
                    } else if status.as_u16() == 404 {
                        break;
                    } else {
                        return Err(last_err);
                    }
                }
                Err(e) => {
                    let clean_err = e.without_url().to_string();
                    last_err = format!("Gemini request failed ({}): {}", m, clean_err);
                    if attempt == 0 {
                        tokio::time::sleep(std::time::Duration::from_millis(800)).await;
                        continue;
                    }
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

    Ok(text.to_string())
}

pub async fn chat_with_library(
    db: &Database,
    messages: Vec<AiChatMessage>,
    statuses: &[String],
    allow_outside: bool,
    media_filter: &str, // "all" | "movie" | "tv"
) -> Result<AiChatResponse, String> {
    let settings = db.get_settings()?;
    let api_key = settings.gemini_api_key.trim().to_string();
    if api_key.is_empty() {
        return Err("Gemini API key is not configured. Add it in Settings first.".to_string());
    }
    let models_to_try = build_models_to_try(&settings.gemini_model);

    let catalog = build_compact_catalog(db, statuses, media_filter)?;

    let scope_instruction = if allow_outside {
        "Prioritize titles from the user's library list below, and mention their [id] when recommending owned titles. If nothing in the library fits their mood well, you may also suggest outside titles (clearly noting they are not in the local library)."
    } else {
        "Only recommend titles from the user's library list below (which is already filtered to the user's selected statuses). Never invent titles not in the list."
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

    let text = call_gemini_json(None, &client, &api_key, &models_to_try, &body, None).await?;

    if let Ok(parsed) = serde_json::from_str::<AiChatResponse>(&text) {
        return Ok(parsed);
    }

    Ok(AiChatResponse {
        reply: text,
        recommended_ids: Vec::new(),
    })
}

#[derive(Deserialize)]
struct MoodBatchResponse {
    items: Vec<MoodBatchItem>,
}

#[derive(Deserialize)]
struct MoodBatchItem {
    id: i64,
    suggested_mood: String,
    reason: String,
    source: String,
}

struct MoodCandidateRow {
    id: i64,
    media_type: String,
    title: String,
    year: Option<i32>,
    director: Option<String>,
    genres: Vec<String>,
    keywords: Vec<String>,
    overview: Option<String>,
    poster_local_path: Option<String>,
    current_mood: String,
}

pub async fn suggest_moods_with_ai(
    app: &tauri::AppHandle,
    db: &Database,
    scope: &str, // "uncategorized" | "all_unlocked" | "selected"
    media_ids: Option<Vec<i64>>,
) -> Result<Vec<AiMoodSuggestion>, String> {
    let settings = db.get_settings()?;
    let api_key = settings.gemini_api_key.trim().to_string();
    if api_key.is_empty() {
        return Err("Gemini API key is not configured. Add it in Settings first.".to_string());
    }
    let models_to_try = build_models_to_try(&settings.gemini_model);

    let candidates: Vec<MoodCandidateRow> = {
        let conn = db.conn.lock().map_err(|e| e.to_string())?;
        let selected_set: Option<std::collections::HashSet<i64>> = media_ids
            .filter(|ids| !ids.is_empty())
            .map(|ids| ids.into_iter().collect());

        let sql = if selected_set.is_some() {
            "SELECT id, media_type, title, year, director, genres_json, keywords_json, overview, poster_local_path, mood
             FROM media_items
             ORDER BY title ASC"
        } else if scope == "uncategorized" {
            "SELECT id, media_type, title, year, director, genres_json, keywords_json, overview, poster_local_path, mood
             FROM media_items
             WHERE mood = 'uncategorized' AND mood_locked = 0
             ORDER BY title ASC"
        } else {
            "SELECT id, media_type, title, year, director, genres_json, keywords_json, overview, poster_local_path, mood
             FROM media_items
             WHERE mood_locked = 0
             ORDER BY title ASC"
        };
        let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let g_str: String = r.get(5)?;
                let k_str: String = r.get(6)?;
                Ok(MoodCandidateRow {
                    id: r.get(0)?,
                    media_type: r.get(1)?,
                    title: r.get(2)?,
                    year: r.get(3)?,
                    director: r.get(4)?,
                    genres: serde_json::from_str(&g_str).unwrap_or_default(),
                    keywords: serde_json::from_str(&k_str).unwrap_or_default(),
                    overview: r.get(7)?,
                    poster_local_path: r.get(8)?,
                    current_mood: r.get(9)?,
                })
            })
            .map_err(|e| e.to_string())?
            .filter_map(|r| r.ok())
            .filter(|row| match &selected_set {
                Some(set) => set.contains(&row.id),
                None => true,
            })
            .collect();
        rows
    };

    if candidates.is_empty() {
        return Ok(Vec::new());
    }

    let system_prompt = "You are a film & TV mood curator reviewing existing mood assignments across four moods:\n\
        - light: Effortless / Playful (comedies, slapstick, action-comedies, cozy animation, fun/playful adventures, feel-good romances, sitcoms, stand-up)\n\
        - heavy: Emotional / Reflective (arthouse dramas, tragedies, slow cinema, poignant biographies, war dramas, melancholic/philosophical films)\n\
        - intense: Visceral / Adrenaline (horror, survival, tense thrillers, visceral/gritty action, disaster)\n\
        - curious: Mental / Investigative (mysteries, neo-noir, mind-bending sci-fi, investigative crime, documentaries)\n\n\
        CRITICAL RULES:\n\
        1. Each title includes its `current_mood`. PRESERVE `current_mood` by default whenever it is already reasonable or a valid fit.\n\
           - Do NOT move comedies, action-comedies (e.g. Police Story), slapstick/silent comedies (e.g. Safety Last!), playful/romantic comedies (e.g. Love Exposure), or fun animated/comic-book adventures (e.g. Spider-Man) out of `light` just because they contain action, stunts, or drama.\n\
        2. ONLY include a title in `items` if you are highly confident `current_mood` is clearly wrong (or `uncategorized`) and needs to change.\n\
           - If no titles in the batch need changes, return `{\"items\": []}`.\n\
        3. First rely on your own knowledge of the title's tone and pacing (source=\"knowledge\"). If unfamiliar, use synopsis, genres, keywords, and director (source=\"metadata\").\n\
        4. Keep `reason` to 1 concise sentence explaining why the new mood fits better.";

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(35))
        .build()
        .map_err(|e| e.to_string())?;

    let mut suggestions = Vec::new();
    let total_titles = candidates.len();
    let batch_size = 10usize;
    let mut processed = 0usize;

    let _ = app.emit(
        "ai-mood-progress",
        json!({
            "current": 0,
            "total": total_titles,
            "message": format!("Getting {} title{} ready...", total_titles, if total_titles == 1 { "" } else { "s" })
        }),
    );

    for chunk in candidates.chunks(batch_size) {
        let mut lines = Vec::with_capacity(chunk.len());
        for c in chunk {
            let yr = c.year.map(|y| y.to_string()).unwrap_or_else(|| "?".to_string());
            let dir = c.director.as_deref().unwrap_or("Unknown");
            let genres_str = if c.genres.is_empty() {
                "None".to_string()
            } else {
                c.genres.join(", ")
            };
            let kw = if c.keywords.is_empty() {
                "None".to_string()
            } else {
                c.keywords.iter().take(6).cloned().collect::<Vec<_>>().join(", ")
            };
            let ov = c
                .overview
                .as_deref()
                .unwrap_or("")
                .chars()
                .take(120)
                .collect::<String>();
            lines.push(format!(
                "id={} | current_mood={} | {} | {} ({}) | dir: {} | genres: {} | keywords: {} | synopsis: {}",
                c.id, c.current_mood, c.media_type, c.title, yr, dir, genres_str, kw, ov
            ));
        }

        let body = json!({
            "systemInstruction": {
                "parts": [{ "text": system_prompt }]
            },
            "contents": [{
                "role": "user",
                "parts": [{ "text": format!("Categorize these titles:\n{}", lines.join("\n")) }]
            }],
            "generationConfig": {
                "temperature": 0.1,
                "responseMimeType": "application/json",
                "responseSchema": {
                    "type": "OBJECT",
                    "properties": {
                        "items": {
                            "type": "ARRAY",
                            "items": {
                                "type": "OBJECT",
                                "properties": {
                                    "id": { "type": "INTEGER" },
                                    "suggested_mood": {
                                        "type": "STRING",
                                        "enum": ["light", "heavy", "intense", "curious"]
                                    },
                                    "reason": { "type": "STRING" },
                                    "source": {
                                        "type": "STRING",
                                        "enum": ["knowledge", "metadata"]
                                    }
                                },
                                "required": ["id", "suggested_mood", "reason", "source"]
                            }
                        }
                    },
                    "required": ["items"]
                }
            }
        });

        let text = call_gemini_json(
            Some(app),
            &client,
            &api_key,
            &models_to_try,
            &body,
            Some((processed, total_titles)),
        )
        .await?;
        let parsed: MoodBatchResponse = serde_json::from_str(&text)
            .map_err(|e| format!("Failed to parse AI mood suggestions: {}", e))?;

        for item in parsed.items {
            if let Some(cand) = chunk.iter().find(|c| c.id == item.id) {
                let mood_norm = item.suggested_mood.trim().to_lowercase();
                if matches!(mood_norm.as_str(), "light" | "heavy" | "intense" | "curious")
                    && mood_norm != cand.current_mood
                {
                    suggestions.push(AiMoodSuggestion {
                        id: cand.id,
                        title: cand.title.clone(),
                        year: cand.year,
                        poster_local_path: cand.poster_local_path.clone(),
                        current_mood: cand.current_mood.clone(),
                        suggested_mood: mood_norm,
                        reason: item.reason.trim().to_string(),
                        source: if item.source == "metadata" {
                            "metadata".to_string()
                        } else {
                            "knowledge".to_string()
                        },
                    });
                }
            }
        }

        processed += chunk.len();
        let _ = app.emit(
            "ai-mood-progress",
            json!({
                "current": processed,
                "total": total_titles,
                "message": format!("Reviewed {} of {} titles...", processed, total_titles)
            }),
        );
    }

    Ok(suggestions)
}

fn build_compact_catalog(
    db: &Database,
    statuses: &[String],
    media_filter: &str,
) -> Result<String, String> {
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
        if !statuses.is_empty() && !statuses.iter().any(|s| s == &status) {
            continue;
        }
        if statuses.is_empty() {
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
