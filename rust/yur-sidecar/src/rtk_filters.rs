//! Batch API #30: GET /api/yur/rtk/filters read-only
//! (docs/rust-parity-ledger.md). Cermin
//! src/app/api/yur/rtk/filters/route.js + src/lib/yur/rtk.js
//! (rtkFilterCatalog, normalizeFilterCategory, isFilterEnabled) +
//! src/lib/yur/pipelineSettings.js (normalizeRtkAllowlist,
//! RTK_FILTER_IDS, RTK_CATEGORIES, RTK_CATEGORY_ALIASES).
//! Data 55 filter dari codegen JS hidup
//! (scripts/gen-rtk-filters-catalog.mjs); katalog gagal parse =
//! fallback Node.

use serde_json::{json, Map, Value};
use std::collections::HashSet;
use std::sync::OnceLock;

use crate::models_mut::js_trim;

const RAW: &str = include_str!("rtk_filters_catalog.json");

struct Filter {
    id: String,
    label: String,
    category: String,
    description: String,
    priority: Value,
}

struct Catalog {
    filter_ids: Vec<String>,
    categories: Vec<String>,
    category_aliases: Vec<(String, String)>,
    filters: Vec<Filter>,
}

/// Hasil handler GET /api/yur/rtk/filters.
pub enum RouteOutcome {
    Ok(Value),
    /// 400 dinamis `{error: msg}` (pesan validasi allowlist).
    BadRequest(String),
    /// Katalog ter-embed tidak valid -> proxy Node utuh.
    Fallback,
}

fn parse_string_array(v: Option<&Value>) -> Option<Vec<String>> {
    let arr = v?.as_array()?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let s = item.as_str()?;
        if s.is_empty() {
            return None;
        }
        out.push(s.to_string());
    }
    Some(out)
}

fn parse_catalog() -> Option<Catalog> {
    let value: Value = serde_json::from_str(RAW).ok()?;
    let obj = value.as_object()?;
    let filter_ids = parse_string_array(obj.get("filterIds"))?;
    let categories = parse_string_array(obj.get("categories"))?;
    let aliases_obj = obj.get("categoryAliases")?.as_object()?;
    let mut category_aliases = Vec::with_capacity(aliases_obj.len());
    for (k, v) in aliases_obj {
        let target = v.as_str()?;
        if k.is_empty() || target.is_empty() {
            return None;
        }
        category_aliases.push((k.clone(), target.to_string()));
    }
    let mut filters = Vec::new();
    for f in obj.get("filters")?.as_array()? {
        let fo = f.as_object()?;
        let id = fo.get("id")?.as_str()?;
        let label = fo.get("label")?.as_str()?;
        let category = fo.get("category")?.as_str()?;
        let description = fo.get("description")?.as_str()?;
        let priority = fo.get("priority")?;
        if id.is_empty() || !priority.is_number() {
            return None;
        }
        filters.push(Filter {
            id: id.to_string(),
            label: label.to_string(),
            category: category.to_string(),
            description: description.to_string(),
            priority: priority.clone(),
        });
    }

    // Validasi kanonis: id filter unik dan set == filterIds,
    // kategori filter/alias target harus ada di categories.
    let known_ids: HashSet<&str> = filter_ids.iter().map(String::as_str).collect();
    if known_ids.len() != filter_ids.len() {
        return None;
    }
    let known_categories: HashSet<&str> = categories.iter().map(String::as_str).collect();
    if known_categories.len() != categories.len() {
        return None;
    }
    let mut seen_ids = HashSet::new();
    for f in &filters {
        if !known_ids.contains(f.id.as_str())
            || !known_categories.contains(f.category.as_str())
            || !seen_ids.insert(f.id.as_str())
        {
            return None;
        }
    }
    if seen_ids.len() != known_ids.len() {
        return None;
    }
    if category_aliases
        .iter()
        .any(|(_, target)| !known_categories.contains(target.as_str()))
    {
        return None;
    }
    Some(Catalog {
        filter_ids,
        categories,
        category_aliases,
        filters,
    })
}

fn catalog() -> Option<&'static Catalog> {
    static CATALOG: OnceLock<Option<Catalog>> = OnceLock::new();
    CATALOG.get_or_init(parse_catalog).as_ref()
}

/// parseList route JS: null (absen) -> None; "" -> [];
/// selain itu split(",") + trim JS + buang empty.
pub fn parse_list(value: Option<&str>) -> Option<Vec<String>> {
    let v = value?;
    if v.is_empty() {
        return Some(Vec::new());
    }
    Some(
        v.split(',')
            .map(|part| js_trim(part).to_string())
            .filter(|s| !s.is_empty())
            .collect(),
    )
}

/// normalizeFilterCategory JS: trim + lowercase; git/build/test/
/// package tetap; docker/cloud/infra -> docker; lainnya -> system.
pub fn normalize_filter_category(cat: &str) -> &'static str {
    match js_trim(cat).to_lowercase().as_str() {
        "git" => "git",
        "build" => "build",
        "test" => "test",
        "package" => "package",
        "docker" | "cloud" | "infra" => "docker",
        _ => "system",
    }
}

/// normalizeRtkAllowlist JS untuk query string: nilai absen ->
/// Ok(None) (undefined), "" -> Ok(Some([])), selain itu daftar id
/// ternormalisasi (trim + lowercase + alias + dedupe urutan
/// pertama). Pelanggaran -> Err(pesan 400 persis route JS).
fn normalize_allowlist(
    raw: Option<&str>,
    label: &str,
    known: &[String],
    aliases: &[(String, String)],
) -> Result<Option<Vec<String>>, String> {
    let Some(items) = parse_list(raw) else {
        return Ok(None);
    };
    let mut out: Vec<String> = Vec::new();
    for raw_item in items {
        let normalized = js_trim(&raw_item).to_lowercase();
        let id = aliases
            .iter()
            .find(|(alias, _)| *alias == normalized)
            .map(|(_, target)| target.clone())
            .unwrap_or(normalized);
        if !known.contains(&id) {
            return Err(format!(
                "{label} RTK tidak dikenal: \"{raw_item}\" (lihat GET /api/yur/rtk/filters)"
            ));
        }
        if !out.contains(&id) {
            out.push(id);
        }
    }
    Ok(Some(out))
}

/// Sort default JS Array.prototype.sort(): perbandingan code unit
/// UTF-16 naik.
fn js_sort_strings(mut v: Vec<String>) -> Vec<String> {
    v.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    v
}

fn filter_enabled(f: &Filter, filters: Option<&[String]>, categories: Option<&[String]>) -> bool {
    let filter_ok = match filters {
        Some(list) => {
            // isFilterEnabled JS: String(v).trim().toLowerCase() === f.id
            list.iter().any(|v| js_trim(v).to_lowercase() == f.id)
        }
        None => true,
    };
    let category_ok = match categories {
        Some(list) => list
            .iter()
            .any(|c| normalize_filter_category(c) == f.category),
        None => true,
    };
    filter_ok && category_ok
}

fn build_response(
    cat: &Catalog,
    filters: Option<&[String]>,
    categories: Option<&[String]>,
) -> Value {
    let mut unique_categories: Vec<String> = Vec::new();
    for f in &cat.filters {
        if !unique_categories.contains(&f.category) {
            unique_categories.push(f.category.clone());
        }
    }
    let categories_out = js_sort_strings(unique_categories);
    let items: Vec<Value> = cat
        .filters
        .iter()
        .map(|f| {
            let mut item = Map::new();
            item.insert("id".into(), Value::String(f.id.clone()));
            item.insert("label".into(), Value::String(f.label.clone()));
            item.insert("category".into(), Value::String(f.category.clone()));
            item.insert("description".into(), Value::String(f.description.clone()));
            item.insert("priority".into(), f.priority.clone());
            item.insert(
                "enabled".into(),
                Value::Bool(filter_enabled(f, filters, categories)),
            );
            Value::Object(item)
        })
        .collect();
    let mut out = Map::new();
    out.insert("total".into(), json!(cat.filters.len()));
    out.insert(
        "categories".into(),
        Value::Array(categories_out.into_iter().map(Value::String).collect()),
    );
    out.insert("filters".into(), Value::Array(items));
    Value::Object(out)
}

/// Handler GET /api/yur/rtk/filters dari query string mentah.
pub fn route_response(query: Option<&str>) -> RouteOutcome {
    let Some(cat) = catalog() else {
        return RouteOutcome::Fallback;
    };
    let filters_raw = crate::query_param(query, "filters");
    let categories_raw = crate::query_param(query, "categories");
    let filters_allow =
        match normalize_allowlist(filters_raw.as_deref(), "Filter", &cat.filter_ids, &[]) {
            Ok(v) => v,
            Err(msg) => return RouteOutcome::BadRequest(msg),
        };
    let categories_allow = match normalize_allowlist(
        categories_raw.as_deref(),
        "Kategori",
        &cat.categories,
        &cat.category_aliases,
    ) {
        Ok(v) => v,
        Err(msg) => return RouteOutcome::BadRequest(msg),
    };
    RouteOutcome::Ok(build_response(
        cat,
        filters_allow.as_deref(),
        categories_allow.as_deref(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ok(query: Option<&str>) -> Value {
        match route_response(query) {
            RouteOutcome::Ok(v) => v,
            RouteOutcome::BadRequest(msg) => panic!("expected Ok, got 400: {msg}"),
            RouteOutcome::Fallback => panic!("expected Ok, got Fallback"),
        }
    }

    #[test]
    fn katalog_lengkap_dan_urutan() {
        let cat = catalog().expect("katalog valid");
        assert_eq!(cat.filters.len(), 55);
        assert_eq!(cat.filter_ids.len(), 55);
        let v = ok(None);
        assert_eq!(v["total"], 55);
        assert_eq!(v["filters"].as_array().unwrap().len(), 55);
        let cats: Vec<&str> = v["categories"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| c.as_str().unwrap())
            .collect();
        assert_eq!(
            cats,
            ["build", "docker", "git", "package", "system", "test"]
        );
        // Urutan loadRtkFilters: priority desc lalu id.localeCompare.
        assert_eq!(v["filters"][0]["id"], "git-status");
        assert_eq!(v["filters"][0]["priority"], 95);
        assert_eq!(v["filters"][54]["id"], "generic-output");
    }

    #[test]
    fn urutan_kunci_respons_dan_item() {
        let v = ok(Some("filters=git-status"));
        let text = serde_json::to_string(&v).unwrap();
        assert!(text.starts_with(
            r#"{"total":55,"categories":["build","docker","git","package","system","test"],"filters":[{"id":"git-status","label":"#,
        ));
        assert!(text.contains(r#""priority":95,"enabled":true}"#));
        // Item berikutnya punya enabled false.
        let second = &v["filters"][1];
        assert_eq!(second["id"], "git-branch");
        assert_eq!(second["enabled"], false);
    }

    #[test]
    fn absent_vs_kosong() {
        let all = ok(None);
        assert!(all["filters"]
            .as_array()
            .unwrap()
            .iter()
            .all(|f| f["enabled"] == true));
        for q in ["filters=", "categories=", "filters=&categories="] {
            let v = ok(Some(q));
            assert!(
                v["filters"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .all(|f| f["enabled"] == false),
                "query {q} harus menonaktifkan semua filter"
            );
            assert_eq!(v["total"], 55);
        }
    }

    #[test]
    fn filter_valid_dan_normalisasi_dedupe() {
        let v = ok(Some("filters=%20GIT-STATUS,git-status,build-typescript"));
        let enabled: Vec<&str> = v["filters"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|f| f["enabled"] == true)
            .map(|f| f["id"].as_str().unwrap())
            .collect();
        assert_eq!(enabled, ["git-status", "build-typescript"]);
        // Spasi kosong di item dibuang.
        let v2 = ok(Some("filters=git-branch,,%20git-diff%20"));
        let enabled2: Vec<&str> = v2["filters"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|f| f["enabled"] == true)
            .map(|f| f["id"].as_str().unwrap())
            .collect();
        assert_eq!(enabled2, ["git-branch", "git-diff"]);
    }

    #[test]
    fn kategori_valid_dan_alias() {
        let v = ok(Some("categories=cloud,git"));
        let enabled: Vec<&str> = v["filters"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|f| f["enabled"] == true)
            .map(|f| f["id"].as_str().unwrap())
            .collect();
        assert!(enabled.contains(&"git-status"));
        assert!(enabled.contains(&"docker-logs"));
        assert!(!enabled.contains(&"build-typescript"));
        assert_eq!(
            v["filters"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|f| f["enabled"] == true)
                .count(),
            v["filters"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|f| f["category"] == "git" || f["category"] == "docker")
                .count()
        );
        for (alias, target) in [
            ("shell", "system"),
            ("generic", "system"),
            ("infra", "docker"),
            ("cloud", "docker"),
        ] {
            let va = ok(Some(&format!("categories={alias}")));
            assert!(va["filters"]
                .as_array()
                .unwrap()
                .iter()
                .all(|f| (f["enabled"] == true) == (f["category"] == target)));
        }
    }

    #[test]
    fn and_filters_dan_categories() {
        let v = ok(Some("filters=git-status,git-branch&categories=git"));
        let enabled: Vec<&str> = v["filters"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|f| f["enabled"] == true)
            .map(|f| f["id"].as_str().unwrap())
            .collect();
        assert_eq!(enabled, ["git-status", "git-branch"]);
        let v2 = ok(Some("filters=git-status&categories=build"));
        assert!(v2["filters"]
            .as_array()
            .unwrap()
            .iter()
            .all(|f| f["enabled"] == false));
    }

    #[test]
    fn pesan_400_persis_dan_urutan_validasi() {
        let cases = [
            (
                "filters=nope",
                r#"Filter RTK tidak dikenal: "nope" (lihat GET /api/yur/rtk/filters)"#,
            ),
            (
                "filters=%20NOPE%20",
                r#"Filter RTK tidak dikenal: "NOPE" (lihat GET /api/yur/rtk/filters)"#,
            ),
            (
                "categories=nope",
                r#"Kategori RTK tidak dikenal: "nope" (lihat GET /api/yur/rtk/filters)"#,
            ),
            (
                "categories=%20CloudWeb%20",
                r#"Kategori RTK tidak dikenal: "CloudWeb" (lihat GET /api/yur/rtk/filters)"#,
            ),
            (
                "filters=bad1&categories=bad2",
                r#"Filter RTK tidak dikenal: "bad1" (lihat GET /api/yur/rtk/filters)"#,
            ),
            (
                "filters=toString",
                r#"Filter RTK tidak dikenal: "toString" (lihat GET /api/yur/rtk/filters)"#,
            ),
        ];
        for (q, expected) in cases {
            match route_response(Some(q)) {
                RouteOutcome::BadRequest(msg) => assert_eq!(msg, expected, "query {q}"),
                _ => panic!("query {q} harus 400"),
            }
        }
    }

    #[test]
    fn parse_list_semantik_js() {
        assert_eq!(parse_list(None), None);
        assert_eq!(parse_list(Some("")), Some(vec![]));
        assert_eq!(parse_list(Some("   ")), Some(vec![]));
        assert_eq!(
            parse_list(Some(",a,, b ,")),
            Some(vec!["a".into(), "b".into()])
        );
        assert_eq!(parse_list(Some("a,b")), Some(vec!["a".into(), "b".into()]));
        assert_eq!(normalize_filter_category(" Cloud "), "docker");
        assert_eq!(normalize_filter_category("SHELL"), "system");
        assert_eq!(normalize_filter_category("Git"), "git");
        assert_eq!(normalize_filter_category("lain"), "system");
    }

    #[test]
    fn query_plus_jadi_spasi_dan_pertama_menang() {
        // URLSearchParams: '+' -> spasi, first match menang.
        let v = ok(Some("filters=git-status+&filters=build-typescript"));
        let enabled: Vec<&str> = v["filters"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|f| f["enabled"] == true)
            .map(|f| f["id"].as_str().unwrap())
            .collect();
        assert_eq!(enabled, ["git-status"]);
    }
}
