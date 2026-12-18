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

/// Kunci integer-like JS Object.entries naik ke depan; katalog
/// berisi id begitu = urutan tak bisa dicerminkan -> fallback.
fn integer_like(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()) && (s.len() == 1 || !s.starts_with('0'))
}

/// Bentuk katalog kanonis saja; non-kanonis -> None fallback
/// Node (codegen juga gagal keras, ini lapis kedua).
fn canonical_catalog(cat: &Value) -> Option<()> {
    let providers = cat.get("providers")?.as_array()?;
    let mut ids = HashSet::new();
    for p in providers {
        let id = p.get("id")?.as_str()?;
        let name = p.get("name")?.as_str()?;
        if id.is_empty() || name.is_empty() || integer_like(id) || !ids.insert(id) {
            return None;
        }
        match p.get("alias") {
            Some(Value::Null) => {}
            Some(Value::String(a))
                if !a.is_empty() && !matches!(a.as_str(), "undefined" | "null" | "__proto__") => {}
            _ => return None,
        }
    }
    for entry in cat.get("providerModels")?.as_array()? {
        let alias = entry.get(0)?.as_str()?;
        if alias.is_empty()
            || matches!(
                alias,
                "undefined"
                    | "null"
                    | "__proto__"
                    | "constructor"
                    | "toString"
                    | "hasOwnProperty"
                    | "valueOf"
                    | "__defineGetter__"
                    | "__defineSetter__"
                    | "__lookupGetter__"
                    | "__lookupSetter__"
                    | "isPrototypeOf"
                    | "propertyIsEnumerable"
                    | "toLocaleString"
            )
        {
            return None;
        }
        for m in entry.get(1)?.as_array()? {
            // Model string / id-name non-string = non-kanonis.
            m.get("id")?.as_str()?;
            m.get("name")?.as_str()?;
        }
    }
    let tool = cat.get("claudeTool")?;
    for e in tool.get("defaultModels")?.as_array()? {
        for k in ["alias", "id", "defaultValue"] {
            match e.get(k) {
                Some(Value::Null) => {}
                Some(Value::String(s)) if !s.is_empty() => {}
                _ => return None,
            }
        }
    }
    for a in tool.get("modelAliases")?.as_array()? {
        if a.as_str().is_none_or(|s| s.is_empty()) {
            return None;
        }
    }
    Some(())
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
    canonical_catalog(&cat)?;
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
    // Sorting ambigu ASCII -> fallback Node utuh:
    // - karakter di luar [A-Za-z0-9 .-/&()+] (mis. _ ~ @) punya
    //   bobot ICU yang tak dicerminkan lowercase/strip
    //   ("A_B" vs "A0" terbalik di JS);
    // - pasangan lowercase-sama tapi kapital beda ("Foo"/"foo")
    //   urutan ICU-nya kebalikan tie-break byte Rust;
    // - pasangan yang urutan lowercase-nya beda dari urutan
    //   alfanumerik-saja (mis. "AI/ML API" vs "AI21 Labs",
    //   "QwenCloud" vs "Qwen Cloud").
    if out.iter().any(|p| {
        !p["name"].as_str().unwrap_or("").chars().all(|c| {
            c.is_ascii_alphanumeric() || matches!(c, ' ' | '.' | '-' | '/' | '&' | '(' | ')' | '+')
        })
    }) {
        return None;
    }
    let strip = |s: &str| -> String {
        s.to_lowercase()
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .collect()
    };
    for i in 0..out.len() {
        for j in (i + 1)..out.len() {
            if out[i]["matchType"] != out[j]["matchType"] {
                continue;
            }
            let (na, nb) = (
                out[i]["name"].as_str().unwrap_or(""),
                out[j]["name"].as_str().unwrap_or(""),
            );
            if na.to_lowercase() == nb.to_lowercase() && na != nb {
                return None;
            }
            // First-diff punct-vs-punct: urutan ICU tanda baca
            // (space - . ( ) / & +) != urutan byte.
            {
                let (la, lb) = (na.to_lowercase(), nb.to_lowercase());
                let (ba, bb) = (la.as_bytes(), lb.as_bytes());
                let mut i = 0;
                while i < ba.len().min(bb.len()) && ba[i] == bb[i] {
                    i += 1;
                }
                if i < ba.len().min(bb.len())
                    && !ba[i].is_ascii_alphanumeric()
                    && !bb[i].is_ascii_alphanumeric()
                {
                    // Urutan ICU: space - . ( ) / & +
                    let icu = |c: u8| b" -.()/&+".iter().position(|&x| x == c);
                    match (icu(ba[i]), icu(bb[i])) {
                        (Some(x), Some(y)) if x.cmp(&y) == ba[i].cmp(&bb[i]) => {}
                        _ => return None,
                    }
                }
            }
            if na.to_lowercase().cmp(&nb.to_lowercase()) != strip(na).cmp(&strip(nb)) {
                return None;
            }
        }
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
    canonical_catalog(&cat)?;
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
    fn search_cap100_dan_sorting_ambigu_fallback() {
        // q=te: >100 hasil sebelum cap, urutan tak ambigu.
        let r = search_response(Some("te")).expect("te");
        assert_eq!(r["providers"].as_array().unwrap().len(), 100);
        // q=cloud: pasangan ambigu tanda baca -> fallback Node.
        assert!(search_response(Some("cloud")).is_none());
        assert!(search_response(Some("qwen")).is_none());
    }

    #[test]
    fn presets_claude_dan_cursor_fallback() {
        let existing: HashSet<String> = ["default".to_string()].into_iter().collect();
        let r = presets_response("claude", &existing, false).expect("presets");
        assert!(r["items"].as_array().unwrap().len() > 5);
        let default_item = r["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|i| i["name"] == "default")
            .expect("default preset");
        assert_eq!(default_item["exists"], true);
        assert_eq!(r["toSkip"], 1);
        assert_eq!(
            r["toCreate"].as_u64().unwrap(),
            r["items"].as_array().unwrap().len() as u64 - 1
        );
        assert!(presets_response("cursor", &existing, true).is_none());
        assert!(presets_response("cursor", &existing, false).is_some());
    }
}
