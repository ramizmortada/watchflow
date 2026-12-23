use crate::metadata::provider::MetaCandidate;
use serde::Deserialize;

#[derive(Debug, Deserialize)]
struct ImdbSuggestionResponse {
    #[serde(default)]
    d: Vec<ImdbSuggestionItem>,
}

#[derive(Debug, Deserialize)]
struct ImdbSuggestionItem {
    #[serde(default)]
    id: String,
    #[serde(default)]
    l: String,
    #[serde(default)]
    y: Option<i32>,
    #[serde(default)]
    q: Option<String>,
    #[serde(default)]
    s: Option<String>,
    #[serde(default)]
    i: Option<ImdbSuggestionImage>,
}

#[derive(Debug, Deserialize)]
struct ImdbSuggestionImage {
    #[serde(default, rename = "imageUrl")]
    image_url: String,
}

fn encode_uri_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*b as char);
            }
            _ => {
                out.push_str(&format!("%{:02X}", b));
            }
        }
    }
    out
}

fn map_imdb_kind(q: Option<&str>) -> Option<&'static str> {
    let kind = q.unwrap_or("").trim().to_ascii_lowercase();
    match kind.as_str() {
        "feature" | "tv movie" | "movie" => Some("movie"),
        "tv series" | "tv mini-series" | "tv special" => Some("tv"),
        _ => None,
    }
}

pub fn parse_suggestion_json(raw: &str, media_type_filter: &str) -> Result<Vec<MetaCandidate>, String> {
    let parsed: ImdbSuggestionResponse =
        serde_json::from_str(raw).map_err(|e| format!("Invalid IMDb suggestion JSON: {}", e))?;
    let mut out = Vec::new();
    for item in parsed.d {
        if !item.id.starts_with("tt") || item.l.trim().is_empty() {
            continue;
        }
        let Some(wf_type) = map_imdb_kind(item.q.as_deref()) else {
            continue;
        };
        if media_type_filter != "all" && wf_type != media_type_filter {
            continue;
        }
        let poster_url = item
            .i
            .map(|img| img.image_url.trim().to_string())
            .filter(|u| !u.is_empty());
        out.push(MetaCandidate {
            imdb_id: Some(item.id),
            tmdb_id: None,
            media_type: wf_type.to_string(),
            title: item.l,
            year: item.y,
            director: None,
            runtime: None,
            overview: item.s.filter(|s| !s.trim().is_empty()),
            poster_url,
            genres: vec![],
            rating: None,
            source: "imdb".to_string(),
        });
    }
    Ok(out)
}

pub async fn search(query: &str, media_type_filter: &str) -> Result<Vec<MetaCandidate>, String> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(vec![]);
    }
    let url = format!(
        "https://v3.sg.media-imdb.com/suggestion/x/{}.json",
        encode_uri_component(q)
    );
    let client = crate::shared_http_client();
    let resp = client
        .get(&url)
        .timeout(std::time::Duration::from_secs(8))
        .send()
        .await
        .map_err(|e| format!("IMDb suggestion request failed: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("IMDb suggestion HTTP {}", resp.status()));
    }
    let text = resp.text().await.map_err(|e| e.to_string())?;
    parse_suggestion_json(&text, media_type_filter)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_imdb_suggestion_and_filters_shorts_and_videos() {
        let raw = r#"{
            "d": [
                {"id": "tt1375666", "l": "Inception", "y": 2010, "q": "feature", "s": "Leonardo DiCaprio", "i": {"imageUrl": "https://m.media-amazon.com/images/M/test.jpg"}},
                {"id": "tt1790736", "l": "Inception: The Cobol Job", "y": 2010, "q": "video"},
                {"id": "tt7321322", "l": "Inception", "y": 2014, "q": "short"},
                {"id": "tt0903747", "l": "Breaking Bad", "y": 2008, "q": "TV series", "i": {"imageUrl": "https://m.media-amazon.com/images/M/bb.jpg"}}
            ]
        }"#;
        let all = parse_suggestion_json(raw, "all").unwrap();
        assert_eq!(all.len(), 2);
        assert_eq!(all[0].imdb_id.as_deref(), Some("tt1375666"));
        assert_eq!(all[0].media_type, "movie");
        assert_eq!(all[1].imdb_id.as_deref(), Some("tt0903747"));
        assert_eq!(all[1].media_type, "tv");

        let movies_only = parse_suggestion_json(raw, "movie").unwrap();
        assert_eq!(movies_only.len(), 1);
        assert_eq!(movies_only[0].title, "Inception");
    }
}
