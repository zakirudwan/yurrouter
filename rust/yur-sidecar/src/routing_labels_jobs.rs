//! Batch API #51: GET /api/yur/routing/labels + GET /api/yur/routing/jobs
//! read-only (docs/rust-routing-labels-jobs-spec.md). Cermin persis:
//! - `src/app/api/yur/routing/labels/route.js` (GET) +
//!   `listCapabilityLabels`/`setCapabilityLabel` di
//!   `src/lib/db/repos/yurRepo.js` + `resolveCapabilities` di
//!   `src/lib/yur/capabilities.js`;
//! - `src/app/api/yur/routing/jobs/route.js` (GET) +
//!   `listJobs`/`getJob` di `src/lib/yur/jobs.js`.
//!
//! Hanya GET read-only. Nilai yang tidak bisa dicerminkan persis
//! (BLOB, integer di luar safe JS, REAL non-finite, JSON yang mungkin
//! sah di JS tapi tidak di serde, cabang labels provider+model tanpa
//! baris yang di JS menulis label turunan, id/manifest/createdAt
//! ambigu, data dir relatif/non-UTF8) -> None/Fallback = fallback Node
//! utuh.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use crate::api::{js_ordered, js_ordered_mut, js_truthy};
use crate::routing_config::{json_js_stringify_safe, parse_stored_json};

/// `parseJson(str, fallback)` (src/lib/db/helpers/jsonCol.js):
/// null/undefined -> fallback; non-string -> nilai apa adanya;
/// string JSON valid -> parsed; JSON rusak -> fallback. Err(()) dari
/// parse_stored_json -> None = fallback Node.
fn parse_json_col(v: Option<&Value>, fallback: Value) -> Option<Value> {
    match v {
        None | Some(Value::Null) => Some(fallback),
        Some(Value::String(s)) => match parse_stored_json(s) {
            Err(()) => None,
            Ok(None) => Some(fallback),
            Ok(Some(parsed)) => Some(parsed),
        },
        Some(other) => Some(other.clone()),
    }
}

/// `{ ...r, details: parseJson(r.details, {}) }` untuk list label.
pub fn labels_list_response(rows: &[Value]) -> Option<Value> {
    let mut labels = Vec::with_capacity(rows.len());
    for row in rows {
        let Value::Object(map) = row else {
            return None;
        };
        let details = parse_json_col(map.get("details"), json!({}))?;
        let mut item = map.clone();
        item.insert("details".into(), details);
        let value = Value::Object(item);
        if !json_js_stringify_safe(&value) {
            return None;
        }
        labels.push(value);
    }
    let mut out = Map::new();
    out.insert("labels".into(), Value::Array(labels));
    let mut value = Value::Object(out);
    js_ordered_mut(&mut value);
    Some(value)
}

/// Cabang `provider && model` saat baris label SUDAH ADA (read-only).
/// `resolveCapabilities` memetakan tiap baris ke
/// `{level, details: r.details || {}, source}` lalu route menyebarnya
/// jadi `{provider, model, capability, level, details, source}`.
/// Nol baris = JS menurunkan + MENULIS label -> fallback Node.
pub fn labels_for_model_response(rows: &[Value], provider: &str, model: &str) -> Option<Value> {
    if rows.is_empty() {
        return None;
    }
    let mut labels = Vec::with_capacity(rows.len());
    let mut seen_caps: HashSet<String> = HashSet::new();
    for row in rows {
        let Value::Object(map) = row else {
            return None;
        };
        let capability = map.get("capability")?.clone();
        let cap_key = match &capability {
            Value::String(s) => s.clone(),
            // Map JS memakai key apa adanya; bentuk non-string tidak
            // dicerminkan persis -> fallback Node.
            _ => return None,
        };
        if !seen_caps.insert(cap_key) {
            // Map JS menimpa key duplikat (posisi pertama); tabel
            // nyata ber-PK sehingga duplikat = skema tak biasa.
            return None;
        }
        let level = map.get("level")?.clone();
        let source = map.get("source")?.clone();
        let parsed_details = parse_json_col(map.get("details"), json!({}))?;
        let details = if js_truthy(Some(&parsed_details)) {
            parsed_details
        } else {
            json!({})
        };
        let mut item = Map::new();
        item.insert("provider".into(), Value::String(provider.to_string()));
        item.insert("model".into(), Value::String(model.to_string()));
        item.insert("capability".into(), capability);
        item.insert("level".into(), level);
        item.insert("details".into(), details);
        item.insert("source".into(), source);
        let value = Value::Object(item);
        if !json_js_stringify_safe(&value) {
            return None;
        }
        labels.push(value);
    }
    let mut out = Map::new();
    out.insert("labels".into(), Value::Array(labels));
    let mut value = Value::Object(out);
    js_ordered_mut(&mut value);
    Some(value)
}

pub enum JobOutcome {
    Ok(Value),
    NotFound,
    Fallback,
}

fn is_enoent(e: &std::io::Error) -> bool {
    #[cfg(unix)]
    {
        e.raw_os_error() == Some(2)
    }
    #[cfg(not(unix))]
    {
        e.kind() == std::io::ErrorKind::NotFound
    }
}

fn valid_abs_normalized(p: &str) -> bool {
    p.starts_with('/')
        && (p.len() == 1 || !p.ends_with('/'))
        && !p.contains("//")
        && !p.contains("/./")
        && !p.contains("/../")
        && !p.ends_with("/.")
        && !p.ends_with("/..")
}

/// `jobsDir()` = `path.join(DATA_DIR, "yur-jobs")`. Hanya jalur POSIX
/// absolut ternormalisasi dengan direktori DATA_DIR yang ada; selain
/// itu None = fallback Node.
fn jobs_dir(data_dir: Option<&Path>) -> Option<PathBuf> {
    #[cfg(windows)]
    {
        let _ = data_dir;
        None
    }
    #[cfg(not(windows))]
    {
        // `state.data_dir` di-resolve sekali saat boot dari env DATA_DIR
        // yang sama dengan yang dibaca `src/lib/dataDir.js`.
        let root = data_dir?;
        let s = root.to_str()?;
        if !valid_abs_normalized(s) || !root.is_dir() {
            return None;
        }
        Some(root.join("yur-jobs"))
    }
}

/// Regex `^[A-Za-z0-9_-]+$`.
fn valid_job_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// Bentuk persis `new Date().toISOString()`: `YYYY-MM-DDTHH:MM:SS.sssZ`
/// (24 byte ASCII). Hanya bentuk ini yang urutannya sama dengan
/// `String.localeCompare` di setiap locale ICU (semua string sepanjang
/// 24 dengan pola tanda baca identik di posisi tetap; yang dibandingkan
/// hanya digit 0-9 yang urutannya sama di semua locale). Bentuk lain
/// (tanpa milidetik, offset `+07:00`, huruf kecil, dll.) -> false =
/// fallback Node supaya sort tidak ditebak terhadap locale runtime.
fn canonical_created_at(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 24 {
        return false;
    }
    let sep = [
        (4, b'-'),
        (7, b'-'),
        (10, b'T'),
        (13, b':'),
        (16, b':'),
        (19, b'.'),
        (23, b'Z'),
    ];
    if sep.iter().any(|&(i, c)| b[i] != c) {
        return false;
    }
    b.iter()
        .enumerate()
        .all(|(i, c)| sep.iter().any(|&(j, _)| i == j) || c.is_ascii_digit())
}

/// `listJobs(limit)` terhadap direktori `yur-jobs` yang sudah pasti.
/// Setiap manifest rusak/terbaca gagal dilewati seperti try/catch JS.
/// Item dengan `createdAt` non-string, createdAt kembar (urutan readdir
/// stabil JS bergantung OS), atau bukan ISO kanonik `new Date().toISOString()`
/// -> None = fallback Node. Manifest non-objek selain `null` juga
/// fallback (spread/`String(undefined)` rumit, bukan bentuk normal).
fn list_jobs_at(dir: &Path, limit: usize) -> Option<Value> {
    let read = match std::fs::read_dir(dir) {
        Ok(r) => r,
        Err(e) if is_enoent(&e) => {
            let mut out = Map::new();
            out.insert("jobs".into(), Value::Array(vec![]));
            return Some(Value::Object(out));
        }
        Err(_) => return None,
    };
    let mut items: Vec<(String, Value)> = Vec::new();
    let mut seen_created: HashSet<String> = HashSet::new();
    for entry in read {
        let entry = entry.ok()?;
        let name = match entry.file_name().into_string() {
            Ok(name) => name,
            Err(_) => return None,
        };
        let manifest_path = dir.join(&name).join("manifest.json");
        let bytes = match std::fs::read(&manifest_path) {
            Ok(b) => b,
            Err(_) => continue,
        };
        let raw = match String::from_utf8(bytes) {
            Ok(s) => s,
            Err(_) => return None,
        };
        let manifest = match parse_stored_json(&raw) {
            Ok(None) => continue,
            Ok(Some(v)) => v,
            Err(()) => return None,
        };
        let map = match manifest {
            Value::Object(m) => m,
            Value::Null => continue,
            _ => return None,
        };
        let created = match map.get("createdAt") {
            Some(Value::String(s)) => s.clone(),
            _ => return None,
        };
        if !canonical_created_at(&created) {
            return None;
        }
        if !seen_created.insert(created.clone()) {
            return None;
        }
        let mut out = Map::new();
        if let Some(v) = map.get("jobId") {
            out.insert("jobId".into(), v.clone());
        }
        if let Some(v) = map.get("recipe") {
            out.insert("recipe".into(), v.clone());
        }
        out.insert("createdAt".into(), Value::String(created.clone()));
        if let Some(v) = map.get("ok") {
            out.insert("ok".into(), v.clone());
        }
        let audio = match map.get("audioDurationSec") {
            None | Some(Value::Null) => Value::Null,
            Some(v) => v.clone(),
        };
        out.insert("audioDurationSec".into(), audio);
        let single = match map.get("singleModel") {
            Some(v) if js_truthy(Some(v)) => v.clone(),
            _ => Value::Null,
        };
        out.insert("singleModel".into(), single);
        let item = Value::Object(out);
        if !json_js_stringify_safe(&item) {
            return None;
        }
        items.push((created, item));
    }
    // Semua createdAt lolos `canonical_created_at` (panjang & pola sama),
    // jadi urutan localeCompare = urutan byte digit ascending di semua locale.
    items.sort_by(|a, b| b.0.cmp(&a.0));
    items.truncate(limit);
    let jobs: Vec<Value> = items.into_iter().map(|(_, v)| v).collect();
    let mut out = Map::new();
    out.insert("jobs".into(), Value::Array(jobs));
    let mut value = Value::Object(out);
    js_ordered_mut(&mut value);
    Some(value)
}

pub fn list_jobs(data_dir: Option<&Path>, limit: usize) -> Option<Value> {
    let dir = jobs_dir(data_dir)?;
    list_jobs_at(&dir, limit)
}

fn get_job_at(dir: &Path, id: &str) -> JobOutcome {
    let job_dir = dir.join(id);
    let manifest_path = job_dir.join("manifest.json");
    if !manifest_path.exists() {
        return JobOutcome::NotFound;
    }
    let bytes = match std::fs::read(&manifest_path) {
        Ok(b) => b,
        // Node readFileSync melempar -> route 500; biar Node
        // menghasilkan respons persis.
        Err(_) => return JobOutcome::Fallback,
    };
    let raw = match String::from_utf8(bytes) {
        Ok(s) => s,
        Err(_) => return JobOutcome::Fallback,
    };
    let parsed = match parse_stored_json(&raw) {
        Ok(Some(v)) => v,
        // JSON rusak = JSON.parse melempar -> 500; non-serde -> Node.
        Ok(None) | Err(()) => return JobOutcome::Fallback,
    };
    let Value::Object(map) = parsed else {
        return JobOutcome::Fallback;
    };
    let map = match js_ordered(&Value::Object(map)) {
        Value::Object(m) => m,
        _ => return JobOutcome::Fallback,
    };
    let want_code = map
        .get("artifacts")
        .and_then(|a| a.as_object())
        .and_then(|a| a.get("code"))
        .map(|v| js_truthy(Some(v)))
        .unwrap_or(false);
    let mut code = Value::Null;
    if want_code {
        match std::fs::read(job_dir.join("code.tsx")) {
            Ok(bytes) => match String::from_utf8(bytes) {
                Ok(s) => code = Value::String(s),
                Err(_) => return JobOutcome::Fallback,
            },
            Err(_) => { /* catch {} di JS -> code null */ }
        }
    }
    let manifest_path_str = match manifest_path.to_str() {
        Some(s) => s.to_string(),
        None => return JobOutcome::Fallback,
    };
    let mut out = map;
    out.insert("manifestPath".into(), Value::String(manifest_path_str));
    out.insert("code".into(), code);
    let mut job = Value::Object(out);
    if !json_js_stringify_safe(&job) {
        return JobOutcome::Fallback;
    }
    js_ordered_mut(&mut job);
    let mut response = Map::new();
    response.insert("job".into(), job);
    JobOutcome::Ok(Value::Object(response))
}

pub fn get_job(data_dir: Option<&Path>, id: &str) -> JobOutcome {
    if !valid_job_id(id) {
        return JobOutcome::NotFound;
    }
    let dir = match jobs_dir(data_dir) {
        Some(dir) => dir,
        None => return JobOutcome::Fallback,
    };
    get_job_at(&dir, id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp_dir(tag: &str) -> PathBuf {
        let base = std::env::temp_dir().join(format!("yur-batch51-{}-{}", tag, std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        base
    }

    #[test]
    fn labels_list_mirrors_parse_and_order() {
        let rows = vec![
            json!({
                "provider": "openai", "model": "m", "capability": "chat",
                "level": 8, "details": "{\"b\":1,\"2\":2}", "source": "owner",
                "updatedAt": "t"
            }),
            json!({
                "provider": "openai", "model": "m", "capability": "vision",
                "level": 5, "details": "rusak", "source": "catalog",
                "updatedAt": "t"
            }),
        ];
        let v = labels_list_response(&rows).unwrap();
        let keys: Vec<_> = v["labels"][0]
            .as_object()
            .unwrap()
            .keys()
            .cloned()
            .collect();
        assert_eq!(
            keys,
            vec![
                "provider",
                "model",
                "capability",
                "level",
                "details",
                "source",
                "updatedAt"
            ]
        );
        let details_keys: Vec<_> = v["labels"][0]["details"]
            .as_object()
            .unwrap()
            .keys()
            .cloned()
            .collect();
        assert_eq!(details_keys, vec!["2", "b"]);
        assert_eq!(v["labels"][1]["details"], json!({}));
    }

    #[test]
    fn labels_for_model_uses_existing_rows_only() {
        let rows = vec![json!({
            "provider": "openai", "model": "m", "capability": "chat",
            "level": 8, "details": "null", "source": "owner",
            "updatedAt": "t"
        })];
        let v = labels_for_model_response(&rows, "openai", "m").unwrap();
        let keys: Vec<_> = v["labels"][0]
            .as_object()
            .unwrap()
            .keys()
            .cloned()
            .collect();
        assert_eq!(
            keys,
            vec![
                "provider",
                "model",
                "capability",
                "level",
                "details",
                "source"
            ]
        );
        assert_eq!(v["labels"][0]["details"], json!({}));
        assert!(labels_for_model_response(&[], "openai", "m").is_none());
    }

    #[test]
    fn jobs_list_sort_limit_skip_and_tie() {
        let dir = tmp_dir("list");
        for (name, body) in [
            (
                "a",
                r#"{"jobId":"a","recipe":"r","createdAt":"2026-12-26T09:00:00.000Z","ok":true,"audioDurationSec":0,"singleModel":"x/y"}"#,
            ),
            (
                "b",
                r#"{"jobId":"b","recipe":"r","createdAt":"2026-12-26T10:00:00.000Z","ok":false,"audioDurationSec":null,"singleModel":""}"#,
            ),
            (
                "c",
                r#"{"jobId":"c","recipe":"r","createdAt":"2026-12-26T11:00:00.000Z","audioDurationSec":2.5}"#,
            ),
            ("bad", "{rusak"),
            ("null", "null"),
        ] {
            let d = dir.join(name);
            std::fs::create_dir_all(&d).unwrap();
            std::fs::write(d.join("manifest.json"), body).unwrap();
        }
        let v = list_jobs_at(&dir, 2).unwrap();
        let jobs = v["jobs"].as_array().unwrap();
        assert_eq!(jobs.len(), 2);
        assert_eq!(jobs[0]["jobId"], json!("c"));
        assert_eq!(jobs[0]["audioDurationSec"], json!(2.5));
        assert_eq!(jobs[0]["singleModel"], json!(null));
        assert!(jobs[0].get("ok").is_none());
        assert_eq!(jobs[1]["jobId"], json!("b"));
        assert_eq!(jobs[1]["singleModel"], json!(null));
        // Tie createdAt -> fallback.
        let d = dir.join("tie");
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(
            d.join("manifest.json"),
            r#"{"jobId":"tie","recipe":"r","createdAt":"2026-12-26T11:00:00.000Z"}"#,
        )
        .unwrap();
        assert!(list_jobs_at(&dir, 50).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn jobs_get_variants() {
        let dir = tmp_dir("get");
        let d = dir.join("job-a");
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(
            d.join("manifest.json"),
            r#"{"b":1,"jobId":"job-a","2":2,"artifacts":{"code":"code.tsx"}}"#,
        )
        .unwrap();
        std::fs::write(d.join("code.tsx"), "export const A = 1;\n").unwrap();
        let v = match get_job_at(&dir, "job-a") {
            JobOutcome::Ok(v) => v,
            _ => panic!("harus Ok"),
        };
        let keys: Vec<_> = v["job"].as_object().unwrap().keys().cloned().collect();
        assert_eq!(
            keys,
            vec!["2", "b", "jobId", "artifacts", "manifestPath", "code"]
        );
        assert_eq!(v["job"]["code"], json!("export const A = 1;\n"));
        // code.tsx hilang -> null, bukan fallback.
        let d2 = dir.join("job-b");
        std::fs::create_dir_all(&d2).unwrap();
        std::fs::write(
            d2.join("manifest.json"),
            r#"{"jobId":"job-b","artifacts":{"code":"code.tsx"}}"#,
        )
        .unwrap();
        match get_job_at(&dir, "job-b") {
            JobOutcome::Ok(v) => assert_eq!(v["job"]["code"], Value::Null),
            _ => panic!("harus Ok"),
        }
        assert!(matches!(get_job_at(&dir, "missing"), JobOutcome::NotFound));
        std::fs::create_dir_all(dir.join("bad-json")).unwrap();
        std::fs::write(dir.join("bad-json").join("manifest.json"), "{").unwrap();
        assert!(matches!(get_job_at(&dir, "bad-json"), JobOutcome::Fallback));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn canonical_created_at_only_iso_to_string_shape() {
        let mut list = vec![
            "2026-12-26T10:00:00.000Z",
            "2026-12-26T09:00:00.000Z",
            "2026-12-26T10:00:00.001Z",
            "2026-12-26T10:00:00.010Z",
        ];
        assert!(list.iter().all(|s| canonical_created_at(s)));
        list.sort();
        assert_eq!(
            list,
            vec![
                "2026-12-26T09:00:00.000Z",
                "2026-12-26T10:00:00.000Z",
                "2026-12-26T10:00:00.001Z",
                "2026-12-26T10:00:00.010Z"
            ]
        );
        // Di luar bentuk new Date().toISOString() -> fallback Node.
        for bad in [
            "2026-12-26T10:00:00Z",
            "2026-12-26Z",
            "2026-12-26T10:00:00.000+07:00",
            "2026-12-26t10:00:00.000Z",
            "2026-12-26T10:00:00.000z",
            "2026-12-26T10:00:00.000",
            "2026-12-26 10:00:00.000Z",
            "2026-12-26T10:00:00.00aZ",
            "",
        ] {
            assert!(!canonical_created_at(bad), "harus ditolak: {bad}");
        }
    }
}
