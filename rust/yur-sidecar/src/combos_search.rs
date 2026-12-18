//! Batch API #27 read-only: GET /api/tags,
//! GET /api/providers/search-by-model, GET /api/combos/presets.
//! Data statis ter-embed dari JS hidup (gen-combos-search-catalog.mjs);
//! logika cermin route JS. Subset tak pasti -> None = fallback Node:
//! q non-ASCII, nama provider non-ASCII saat sort, source cursor
//! dengan koneksi cursor aktif (katalog live jaringan tetap Node),
//! presets POST/preview/health tetap Node.

use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

const RAW: &str = include_str!("combos_search_catalog.json");

fn catalog() -> Option<Value> {
    serde_json::from_str(RAW).ok()
}

pub fn tags_response() -> Option<Value> {
    catalog()?.get("tags").cloned()
}

fn js_trim_lower(s: &str) -> Option<String> {
    if !s.is_ascii() {
        return None;
    }
    Some(s.trim().to_lowercase())
}

/// Cermin search-by-model/route.js. None = fallback Node.
pub fn search_response(raw_q: Option<&str>) -> Option<Value> {
    let q = js_trim_lower(raw_q.unwrap_or(""))?;
    if q.chars().count() < 2 {
        return Some(json!({"query": q, "providers": []}));
    }
    let cat = catalog()?;
    let providers = cat.get("providers")?.as_array()?;
    let mut name_by_id: HashMap<&str, Option<&str>> = HashMap::new();
    let mut alias_to_id: HashMap<&str, &str> = HashMap::new();
    for p in providers {
        let id = p.get("id")?.as_str()?;
        name_by_id.insert(id, p.get("name").and_then(Value::as_str));
        if let Some(alias) = p.get("alias").and_then(Value::as_str) {
            alias_to_id.insert(alias, id);
        }
    }
    // byId Map JS: sisip pertama menang posisi, set ulang menimpa
    // nilai tapi posisi tetap. Di sini id unik per alias tujuan.
    let mut order: Vec<String> = Vec::new();
    let mut by_id: HashMap<String, Value> = HashMap::new();
    for entry in cat.get("providerModels")?.as_array()? {
        let alias = entry.get(0)?.as_str()?;
        let models = entry.get(1)?.as_array()?;
        if models.is_empty() {
            continue;
        }
        let mut matched: Vec<String> = Vec::new();
        for m in models {
            let id = m.get("id").and_then(Value::as_str).unwrap_or("");
            let name = m.get("name").and_then(Value::as_str).unwrap_or("");
            if id.to_lowercase().contains(&q) || name.to_lowercase().contains(&q) {
                matched.push(id.to_string());
                if matched.len() >= 10 {
                    break;
                }
            }
        }
        if matched.is_empty() {
            continue;
        }
        let id = alias_to_id.get(alias).copied().unwrap_or(alias).to_string();
        let name = name_by_id
            .get(id.as_str())
            .copied()
            .flatten()
            .unwrap_or(&id)
            .to_string();
        if !by_id.contains_key(&id) {
            order.push(id.clone());
        }
        by_id.insert(
            id.clone(),
            json!({"id": id, "name": name, "matchType": "model", "matchedModels": matched}),
        );
    }
    for p in providers {
        let id = p.get("id")?.as_str()?;
        if by_id.contains_key(id) {
            continue;
        }
        let name = p.get("name").and_then(Value::as_str).unwrap_or("");
        if name.to_lowercase().contains(&q) {
            order.push(id.to_string());
            by_id.insert(
                id.to_string(),
                json!({"id": id, "name": name, "matchType": "name", "matchedModels": []}),
            );
        }
    }
    let mut out: Vec<Value> = order.iter().filter_map(|id| by_id.remove(id)).collect();
    // localeCompare ICU tak bisa dicerminkan persis untuk non-ASCII.
    if out
        .iter()
        .any(|p| !p["name"].as_str().unwrap_or("").is_ascii())
    {
        return None;
    }
    out.sort_by(|a, b| {
        let (ma, mb) = (
            a["matchType"].as_str().unwrap_or(""),
            b["matchType"].as_str().unwrap_or(""),
        );
        if ma != mb {
            return if ma == "model" {
                std::cmp::Ordering::Less
            } else {
                std::cmp::Ordering::Greater
            };
        }
        let (na, nb) = (
            a["name"].as_str().unwrap_or(""),
            b["name"].as_str().unwrap_or(""),
        );
        na.to_lowercase()
            .cmp(&nb.to_lowercase())
            .then_with(|| na.cmp(nb))
    });
    out.truncate(100);
    Some(json!({"query": q, "providers": out}))
}

fn valid_preset_name(name: &str) -> bool {
    !name.is_empty()
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'))
}

fn push_item(
    out: &mut Vec<(String, Vec<String>)>,
    seen: &mut HashSet<String>,
    name: &str,
    models: Vec<String>,
) {
    if !valid_preset_name(name) || seen.contains(name) || models.is_empty() {
        return;
    }
    seen.insert(name.to_string());
    out.push((name.to_string(), models));
}

/// Cermin buildPresetItems statis. cursor_active=true -> None
/// (katalog live Cursor tetap Node). source tak valid ditangani
/// pemanggil (400 persis JS).
pub fn presets_response(
    source: &str,
    existing: &HashSet<String>,
    cursor_active: bool,
) -> Option<Value> {
    if source == "cursor" && cursor_active {
        return None;
    }
    let cat = catalog()?;
    let alias = if source == "cursor" { "cu" } else { "cc" };
    let mut seen = HashSet::new();
    let mut items: Vec<(String, Vec<String>)> = Vec::new();
    for entry in cat.get("providerModels")?.as_array()? {
        if entry.get(0)?.as_str()? != alias {
            continue;
        }
        for m in entry.get(1)?.as_array()? {
            if let Some(id) = m.get("id").and_then(Value::as_str) {
                if !id.is_empty() {
                    push_item(&mut items, &mut seen, id, vec![format!("{alias}/{id}")]);
                }
            }
        }
    }
    if source == "claude" {
        let tool = cat.get("claudeTool")?;
        for e in tool.get("defaultModels")?.as_array()? {
            let name = e
                .get("alias")
                .and_then(Value::as_str)
                .filter(|a| !a.is_empty())
                .or_else(|| e.get("id").and_then(Value::as_str));
            let target = e.get("defaultValue").and_then(Value::as_str);
            if let (Some(name), Some(target)) = (name, target) {
                if !name.is_empty() && !target.is_empty() {
                    push_item(&mut items, &mut seen, name, vec![target.to_string()]);
                }
            }
        }
        for a in tool.get("modelAliases")?.as_array()? {
            let Some(alias_name) = a.as_str() else {
                continue;
            };
            if seen.contains(alias_name) {
                continue;
            }
            let target = match alias_name {
                "default" => Some("cc/claude-sonnet-5"),
                "opusplan" => Some("cc/claude-opus-5"),
                _ => None,
            };
            if let Some(target) = target {
                push_item(&mut items, &mut seen, alias_name, vec![target.to_string()]);
            }
        }
    }
    let items_json: Vec<Value> = items
        .iter()
        .map(|(name, models)| {
            json!({"name": name, "models": models, "exists": existing.contains(name)})
        })
        .collect();
    let to_skip = items.iter().filter(|(n, _)| existing.contains(n)).count();
    Some(json!({
        "source": source,
        "items": items_json,
        "toCreate": items.len() - to_skip,
        "toSkip": to_skip,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tags_statis() {
        let t = tags_response().expect("tags");
        assert_eq!(t["models"][0]["name"], "llama3.2");
    }

    #[test]
    fn search_pendek_dan_model() {
        assert_eq!(
            search_response(Some(" a ")).unwrap(),
            json!({"query": "a", "providers": []})
        );
        let r = search_response(Some("claude")).expect("search");
        assert!(!r["providers"].as_array().unwrap().is_empty());
        assert_eq!(r["providers"][0]["matchType"], "model");
        assert!(search_response(Some("claudé")).is_none());
    }

    #[test]
    fn presets_claude_dan_cursor_fallback() {
        let existing: HashSet<String> = ["default".to_string()].into_iter().collect();
        let r = presets_response("claude", &existing, false).expect("presets");
        assert!(r["items"].as_array().unwrap().len() > 5);
        assert!(presets_response("cursor", &existing, true).is_none());
        assert!(presets_response("cursor", &existing, false).is_some());
    }
}
