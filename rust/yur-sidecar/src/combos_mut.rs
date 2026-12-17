//! Batch mutasi API Rust #1 (docs/rust-api-mutation-batch1-spec.md):
//! fungsi murni CSRF guard + keputusan POST/PUT/DELETE combos,
//! cermin dashboardGuard.js + route combos + combosRepo +
//! comboSteps.js. I/O (body, auth, transaksi, fallback) di main.rs
//! dan yur_db::combos_writer.

use serde_json::{json, Map, Value};
use yur_db::combos_writer::ComboDecision;

// ===== CSRF guard (dashboardGuard.js) =====

/// Keputusan CSRF untuk mutasi /api/*: Some(pesan 403) = tolak.
/// Cermin persis: sec-fetch-site cross-site ditolak; Origin ada
/// wajib host-nya sama dengan header Host (Host kosong = cek
/// dilewati, persis JS); Origin tak terparse ditolak.
pub fn csrf_error(
    sec_fetch_site: Option<&str>,
    origin: Option<&str>,
    host: Option<&str>,
) -> Option<&'static str> {
    if sec_fetch_site == Some("cross-site") {
        return Some("CSRF: cross-site ditolak");
    }
    if let Some(origin) = origin {
        match origin_host(origin) {
            None => return Some("CSRF: Origin tidak valid"),
            Some(oh) => {
                let hh = host.unwrap_or("").to_lowercase();
                if !hh.is_empty() && oh != hh {
                    return Some("CSRF: Origin tidak sama");
                }
            }
        }
    }
    None
}

/// `new URL(origin).host.toLowerCase()` JS, disederhanakan aman:
/// skema://[userinfo@]host[:port]. Bentuk yang parser WHATWG
/// perlakukan khusus (backslash, port default eksplisit) ditolak
/// atau dibandingkan apa adanya — arah aman (lebih ketat),
/// dicatat di spec.
fn origin_host(origin: &str) -> Option<String> {
    if origin.bytes().any(|b| b <= b' ' || b == b'\\') {
        return None;
    }
    let (scheme, rest) = origin.split_once("://")?;
    let mut scheme_chars = scheme.chars();
    if !scheme_chars.next().is_some_and(|c| c.is_ascii_alphabetic())
        || !scheme_chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'))
    {
        return None;
    }
    let authority = rest.split(['/', '?', '#']).next()?;
    let host = authority.rsplit('@').next()?;
    if host.is_empty() {
        return None;
    }
    Some(host.to_lowercase())
}

// ===== Bentuk body =====

#[derive(Debug, Clone, PartialEq)]
pub enum Field {
    Absent,
    Null,
    Text(String),
    List(Vec<Value>),
}

#[derive(Debug, Clone, PartialEq)]
pub struct BodyFields {
    pub name: Field,
    pub models: Field,
    pub kind: Field,
}

pub enum BodyShape {
    /// Bentuk di luar cermin Rust: Node yang menjawab persis JS.
    Fallback,
    /// JSON rusak: catch route JS -> 500 generik.
    Malformed,
    Fields(BodyFields),
}

/// Klasifikasi body mutasi. Hanya objek polos berkunci
/// {name, models, kind} bertipe baik yang ditangani Rust.
pub fn body_shape(bytes: &[u8]) -> BodyShape {
    // Escape surrogate (termasuk pasangan valid) dan nesting
    // dalam: semantik parse JS vs serde beda -> Node.
    if has_surrogate_escape(bytes) || json_depth_bytes(bytes) > 100 {
        return BodyShape::Fallback;
    }
    let Ok(value) = serde_json::from_slice::<Value>(bytes) else {
        return BodyShape::Malformed;
    };
    let Some(obj) = value.as_object() else {
        return BodyShape::Fallback;
    };
    if obj
        .keys()
        .any(|k| !matches!(k.as_str(), "name" | "models" | "kind"))
    {
        return BodyShape::Fallback;
    }
    let text_field = |key: &str| -> Option<Field> {
        match obj.get(key) {
            None => Some(Field::Absent),
            Some(Value::Null) => Some(Field::Null),
            Some(Value::String(s)) => Some(Field::Text(s.clone())),
            Some(_) => None,
        }
    };
    let (Some(name), Some(kind)) = (text_field("name"), text_field("kind")) else {
        return BodyShape::Fallback;
    };
    // name hadir tapi kosong/null: JS PUT menulisnya apa adanya
    // ('' tersimpan, null melanggar NOT NULL -> 500); tidak
    // dicerminkan diam-diam. POST name kosong = 400 required,
    // ditangani decide_post dari Field::Null/Text("") — jadi
    // bentuk ini lolos klasifikasi, decide yang membedakan.
    let models = match obj.get("models") {
        None => Field::Absent,
        Some(Value::Null) => Field::Null,
        Some(Value::Array(items)) => {
            // trim/toLowerCase/slice UTF-16 JS atas non-ASCII dan
            // String(angka) JS untuk angka tak aman tidak
            // dicerminkan: Node.
            if items.iter().any(|v| !mirrorable_value(v)) {
                return BodyShape::Fallback;
            }
            Field::List(items.clone())
        }
        Some(_) => return BodyShape::Fallback,
    };
    BodyShape::Fields(BodyFields { name, models, kind })
}

fn has_surrogate_escape(bytes: &[u8]) -> bool {
    let mut i = 0;
    while i + 5 < bytes.len() {
        if bytes[i] == b'\\' && (bytes[i + 1] == b'u') {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 2..i + 6]) {
                if let Ok(v) = u32::from_str_radix(hex, 16) {
                    if (0xD800..=0xDFFF).contains(&v) {
                        return true;
                    }
                }
            }
            i += 6;
        } else {
            i += 1;
        }
    }
    false
}

fn json_depth_bytes(bytes: &[u8]) -> usize {
    let (mut depth, mut max, mut in_str, mut escaped) = (0usize, 0usize, false, false);
    for &b in bytes {
        if in_str {
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b'"' {
                in_str = false;
            }
            continue;
        }
        match b {
            b'"' => in_str = true,
            b'{' | b'[' => {
                depth += 1;
                max = max.max(depth);
            }
            b'}' | b']' => depth = depth.saturating_sub(1),
            _ => {}
        }
    }
    max
}

/// Nilai yang stringify/String-nya sama di JS dan Rust: string
/// ASCII saja, angka integer aman, bool/null, array/objek
/// rekursif dari itu.
fn mirrorable_value(v: &Value) -> bool {
    match v {
        Value::Null | Value::Bool(_) => true,
        Value::String(s) => s.is_ascii(),
        Value::Number(n) => n
            .as_i64()
            .is_some_and(|i| i.unsigned_abs() <= 9_007_199_254_740_991),
        Value::Array(items) => items.iter().all(mirrorable_value),
        Value::Object(map) => map
            .iter()
            .all(|(k, val)| k.is_ascii() && mirrorable_value(val)),
    }
}

// ===== Baris combos (rowToCombo) =====

struct ComboRow {
    id: String,
    name: String,
    kind: Option<String>,
    models: Value,
    created_at: String,
}

/// Baris mentah writer -> rowToCombo; None = fallback Node
/// (models nesting dalam / non-ASCII di nama-models / angka tak
/// aman di models).
fn combo_rows(rows: &[Value]) -> Option<Vec<ComboRow>> {
    if rows.len() > 10_000 {
        return None;
    }
    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        let name = row.get("name")?.as_str()?;
        let models_text = row.get("models")?.as_str()?;
        if !name.is_ascii()
            || !models_text.is_ascii()
            || json_depth_bytes(models_text.as_bytes()) > 100
        {
            return None;
        }
        // parseJson(row.models, []): rusak -> [].
        let models: Value = serde_json::from_str(models_text).unwrap_or_else(|_| json!([]));
        if !mirrorable_value(&models) {
            return None;
        }
        out.push(ComboRow {
            id: row.get("id")?.as_str()?.to_string(),
            name: name.to_string(),
            kind: row.get("kind").and_then(|v| v.as_str()).map(str::to_string),
            models,
            created_at: row.get("createdAt")?.as_str()?.to_string(),
        });
    }
    Some(out)
}

fn combo_json(
    id: &str,
    name: &str,
    kind: Option<&str>,
    models: &Value,
    created_at: &str,
    updated_at: &str,
    warnings: &[String],
) -> Value {
    let mut map = Map::new();
    map.insert("id".into(), json!(id));
    map.insert("name".into(), json!(name));
    map.insert("kind".into(), kind.map_or(Value::Null, |k| json!(k)));
    map.insert("models".into(), models.clone());
    map.insert("createdAt".into(), json!(created_at));
    map.insert("updatedAt".into(), json!(updated_at));
    if !warnings.is_empty() {
        map.insert("warnings".into(), json!(warnings));
    }
    Value::Object(map)
}

fn error_body(msg: &str) -> Value {
    json!({ "error": msg })
}

pub fn valid_combo_name(name: &str) -> bool {
    !name.is_empty()
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
}

const NAME_FORMAT_ERROR: &str = "Name can only contain letters, numbers, -, _ and .";

// ===== comboSteps.js: normalizeStep/validate/findReferrers =====

enum Step {
    Model,
    ComboRef(String),
    Wildcard(String),
}

fn normalize_step(entry: &Value) -> (Option<Step>, Option<String>) {
    match entry {
        Value::String(s) => {
            if s.trim().is_empty() {
                (None, None)
            } else {
                (Some(Step::Model), None)
            }
        }
        Value::Object(_) | Value::Array(_) => {
            let field = |key: &str| -> Option<String> {
                let v = entry.get(key)?.as_str()?.trim();
                (!v.is_empty()).then(|| v.to_string())
            };
            match entry.get("type").and_then(|v| v.as_str()) {
                Some("model") if field("model").is_some() => (Some(Step::Model), None),
                Some("combo-ref") => match field("combo") {
                    Some(c) => (Some(Step::ComboRef(c)), None),
                    None => (None, Some(unknown_step_warning(entry))),
                },
                Some("wildcard") => match field("pattern") {
                    Some(p) => (Some(Step::Wildcard(p)), None),
                    None => (None, Some(unknown_step_warning(entry))),
                },
                _ => (None, Some(unknown_step_warning(entry))),
            }
        }
        other => {
            let text = match other {
                Value::Null => "null".to_string(),
                Value::Bool(b) => b.to_string(),
                Value::Number(n) => n.to_string(),
                _ => String::new(),
            };
            (
                None,
                Some(format!(
                    "langkah combo tidak dikenal, dilewati: {}",
                    text.chars().take(120).collect::<String>()
                )),
            )
        }
    }
}

fn unknown_step_warning(entry: &Value) -> String {
    // JSON.stringify(entry).slice(0, 120) — ASCII terjamin
    // mirrorable_value, urutan kunci JS lewat js_ordered.
    let text = crate::api::js_ordered(entry).to_string();
    format!(
        "langkah combo tidak dikenal, dilewati: {}",
        text.chars().take(120).collect::<String>()
    )
}

fn lower(s: &str) -> String {
    s.to_ascii_lowercase()
}

fn step_refs(models: &Value) -> Vec<String> {
    let mut refs = Vec::new();
    if let Value::Array(items) = models {
        for raw in items {
            if let (Some(Step::ComboRef(c)), _) = normalize_step(raw) {
                refs.push(lower(&c));
            }
        }
    }
    refs
}

/// findComboReferrers(name, allCombos): nama combo lain yang
/// mereferensikan `name`, urutan allCombos (createdAt ASC).
fn find_referrers(name: &str, all: &[ComboRow]) -> Vec<String> {
    let target = lower(name);
    all.iter()
        .filter(|c| lower(&c.name) != target)
        .filter(|c| step_refs(&c.models).contains(&target))
        .map(|c| c.name.clone())
        .collect()
}

/// validateComboGraph({name, models, allCombos}).
fn validate_graph(name: &str, models: &Value, all: &[ComboRow]) -> (Vec<String>, Vec<String>) {
    let mut errors = Vec::new();
    let mut warnings = Vec::new();
    let steps: &[Value] = match models {
        Value::Array(items) => items,
        _ => &[],
    };
    for raw in steps {
        let (step, warning) = normalize_step(raw);
        if let Some(w) = warning {
            errors.push(w);
        }
        if let Some(Step::Wildcard(pattern)) = step {
            if !pattern.contains(['*', '?']) {
                warnings.push(format!(
                    "wildcard \"{pattern}\" tidak mengandung * atau ? — hanya cocok persis satu model"
                ));
            }
        }
    }
    // Graf nama-lower -> ref-lower; combo yang diedit disubstitusi.
    // Map JS: sisipan terakhir menang untuk nama-lower duplikat.
    let mut graph: Vec<(String, Vec<String>)> = Vec::new();
    let set_graph = |key: String, refs: Vec<String>, graph: &mut Vec<(String, Vec<String>)>| {
        if let Some(slot) = graph.iter_mut().find(|(k, _)| *k == key) {
            slot.1 = refs;
        } else {
            graph.push((key, refs));
        }
    };
    for c in all {
        if lower(&c.name) == lower(name) {
            continue;
        }
        set_graph(lower(&c.name), step_refs(&c.models), &mut graph);
    }
    let self_refs = step_refs(models);
    set_graph(lower(name), self_refs.clone(), &mut graph);
    for r in &self_refs {
        if !graph.iter().any(|(k, _)| k == r) {
            errors.push(format!(
                "combo-ref \"{r}\" tidak ditemukan — buat dulu combo \"{r}\" sebelum merujuknya"
            ));
        } else if let Some(target) = all.iter().rev().find(|c| lower(&c.name) == *r) {
            if let Some(kind) = &target.kind {
                if kind != "llm" {
                    errors.push(format!(
                        "combo-ref \"{r}\" adalah combo virtual (kind {kind}) — hanya combo model biasa yang bisa dirujuk"
                    ));
                }
            }
        }
    }
    fn dfs(
        node: &str,
        graph: &[(String, Vec<String>)],
        stack: &mut Vec<String>,
        errors: &mut Vec<String>,
    ) {
        if let Some(idx) = stack.iter().position(|n| n == node) {
            let mut cycle: Vec<String> = stack[idx..].to_vec();
            cycle.push(node.to_string());
            errors.push(format!(
                "siklus combo-ref terdeteksi: {}",
                cycle.join(" → ")
            ));
            return;
        }
        stack.push(node.to_string());
        if let Some((_, refs)) = graph.iter().find(|(k, _)| k == node) {
            for next in refs.clone() {
                dfs(&next, graph, stack, errors);
            }
        }
        stack.pop();
    }
    dfs(&lower(name), &graph, &mut Vec::new(), &mut errors);
    (errors, warnings)
}

// ===== Keputusan route =====

/// POST /api/combos. `new_id`/`now` disiapkan pemanggil.
pub fn decide_post(rows: &[Value], body: &BodyFields, new_id: &str, now: &str) -> ComboDecision {
    let name = match &body.name {
        Field::Text(s) if !s.is_empty() => s.clone(),
        Field::Absent | Field::Null | Field::Text(_) => {
            return ComboDecision::Respond(400, error_body("Name is required"))
        }
        Field::List(_) => return ComboDecision::Fallback,
    };
    if !valid_combo_name(&name) {
        return ComboDecision::Respond(400, error_body(NAME_FORMAT_ERROR));
    }
    let Some(all) = combo_rows(rows) else {
        return ComboDecision::Fallback;
    };
    if all.iter().any(|c| c.name == name) {
        return ComboDecision::Respond(400, error_body("Combo name already exists"));
    }
    let models = match &body.models {
        Field::List(items) => Value::Array(items.clone()),
        _ => json!([]),
    };
    let (errors, warnings) = validate_graph(&name, &models, &all);
    if !errors.is_empty() {
        return ComboDecision::Respond(400, error_body(&errors.join("; ")));
    }
    // createCombo: kind: data.kind || null.
    let kind = match &body.kind {
        Field::Text(s) if !s.is_empty() => Some(s.clone()),
        _ => None,
    };
    ComboDecision::Insert {
        id: new_id.to_string(),
        name: name.clone(),
        kind: kind.clone(),
        models_json: crate::api::js_ordered(&models).to_string(),
        created_at: now.to_string(),
        updated_at: now.to_string(),
        status: 201,
        body: combo_json(new_id, &name, kind.as_deref(), &models, now, now, &warnings),
    }
}

/// PUT /api/combos/:id, urutan cek persis route JS.
pub fn decide_put(rows: &[Value], id: &str, body: &BodyFields, now: &str) -> ComboDecision {
    // name hadir kosong/null tidak dicerminkan (lihat body_shape).
    if matches!(body.name, Field::Null) || matches!(&body.name, Field::Text(s) if s.is_empty()) {
        return ComboDecision::Fallback;
    }
    let new_name = match &body.name {
        Field::Text(s) => Some(s.clone()),
        _ => None,
    };
    let Some(all) = combo_rows(rows) else {
        return ComboDecision::Fallback;
    };
    if let Some(name) = &new_name {
        if !valid_combo_name(name) {
            return ComboDecision::Respond(400, error_body(NAME_FORMAT_ERROR));
        }
        if all.iter().any(|c| c.name == *name && c.id != id) {
            return ComboDecision::Respond(400, error_body("Combo name already exists"));
        }
    }
    let Some(prev) = all.iter().find(|c| c.id == id) else {
        return ComboDecision::Respond(404, error_body("Combo not found"));
    };
    if let Some(name) = &new_name {
        if *name != prev.name {
            let referrers = find_referrers(&prev.name, &all);
            if !referrers.is_empty() {
                return ComboDecision::Respond(
                    409,
                    error_body(&format!(
                        "Combo \"{}\" masih dirujuk oleh: {}. Hapus dulu ref-nya dari combo tersebut sebelum ganti nama.",
                        prev.name,
                        referrers.join(", ")
                    )),
                );
            }
        }
    }
    let merged_models = match &body.models {
        Field::List(items) => Value::Array(items.clone()),
        Field::Null => Value::Null,
        _ => prev.models.clone(),
    };
    let mut warnings = Vec::new();
    if !matches!(body.models, Field::Absent) || new_name.is_some() {
        let effective_name = new_name.as_deref().unwrap_or(&prev.name);
        let (errors, w) = validate_graph(effective_name, &merged_models, &all);
        if !errors.is_empty() {
            return ComboDecision::Respond(400, error_body(&errors.join("; ")));
        }
        warnings = w;
    }
    // updateCombo merge {...prev, ...body, updatedAt}: kind hadir
    // apa adanya (termasuk ''), absen = prev.
    let merged_name = new_name.clone().unwrap_or_else(|| prev.name.clone());
    let merged_kind = match &body.kind {
        Field::Text(s) => Some(s.clone()),
        Field::Null => None,
        _ => prev.kind.clone(),
    };
    // stringifyJson(merged.models || []).
    let stored_models = if crate::api::js_truthy(Some(&merged_models)) {
        merged_models.clone()
    } else {
        json!([])
    };
    ComboDecision::Update {
        id: id.to_string(),
        name: merged_name.clone(),
        kind: merged_kind.clone(),
        models_json: crate::api::js_ordered(&stored_models).to_string(),
        updated_at: now.to_string(),
        status: 200,
        body: combo_json(
            &prev.id,
            &merged_name,
            merged_kind.as_deref(),
            &merged_models,
            &prev.created_at,
            now,
            &warnings,
        ),
    }
}

/// DELETE /api/combos/:id.
pub fn decide_delete(rows: &[Value], id: &str) -> ComboDecision {
    let Some(all) = combo_rows(rows) else {
        return ComboDecision::Fallback;
    };
    let Some(prev) = all.iter().find(|c| c.id == id) else {
        return ComboDecision::Respond(404, error_body("Combo not found"));
    };
    let referrers = find_referrers(&prev.name, &all);
    if !referrers.is_empty() {
        return ComboDecision::Respond(
            409,
            error_body(&format!(
                "Combo \"{}\" masih dirujuk oleh: {}. Hapus dulu ref-nya dari combo tersebut sebelum menghapus combo ini.",
                prev.name,
                referrers.join(", ")
            )),
        );
    }
    ComboDecision::Delete {
        id: id.to_string(),
        status: 200,
        body: json!({ "success": true }),
    }
}

// ===== id + timestamp =====

/// uuid v4 (paket `uuid` JS) tanpa crate baru.
pub fn uuid_v4() -> String {
    let mut b = [0u8; 16];
    let filled = std::fs::File::open("/dev/urandom")
        .and_then(|mut f| {
            use std::io::Read;
            f.read_exact(&mut b)
        })
        .is_ok();
    if !filled {
        // Cadangan: hash waktu/pid/counter. Id bukan rahasia;
        // yang penting unik + format v4.
        use std::sync::atomic::{AtomicU64, Ordering};
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let seed = format!(
            "{}:{}:{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0),
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::SeqCst)
        );
        let hex = yur_db::hash_api_key(&seed);
        for (i, byte) in b.iter_mut().enumerate() {
            *byte = u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).unwrap_or(0);
        }
    }
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8], b[9], b[10], b[11], b[12], b[13],
        b[14], b[15]
    )
}

/// `new Date(ms).toISOString()` UTC.
pub fn iso_from_ms(ms: i64) -> String {
    let (days, rem) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000));
    let (hh, rem) = (rem / 3_600_000, rem % 3_600_000);
    let (mi, rem) = (rem / 60_000, rem % 60_000);
    let (ss, mmm) = (rem / 1_000, rem % 1_000);
    // Civil from days (Howard Hinnant).
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let mo = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if mo <= 2 { y + 1 } else { y };
    format!("{y:04}-{mo:02}-{d:02}T{hh:02}:{mi:02}:{ss:02}.{mmm:03}Z")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(id: &str, name: &str, kind: Value, models: &str) -> Value {
        json!({"id": id, "name": name, "kind": kind, "models": models,
               "createdAt": "2026-12-17T01:00:00.000Z",
               "updatedAt": "2026-12-17T01:00:00.000Z"})
    }

    fn fields(json_text: &str) -> BodyFields {
        match body_shape(json_text.as_bytes()) {
            BodyShape::Fields(f) => f,
            _ => panic!("harus Fields: {json_text}"),
        }
    }

    #[test]
    fn csrf_cermin_guard() {
        assert_eq!(
            csrf_error(Some("cross-site"), None, Some("localhost:20129")),
            Some("CSRF: cross-site ditolak")
        );
        assert_eq!(
            csrf_error(
                Some("same-origin"),
                Some("http://localhost:20129"),
                Some("localhost:20129")
            ),
            None
        );
        assert_eq!(
            csrf_error(None, Some("https://evil.example"), Some("localhost:20129")),
            Some("CSRF: Origin tidak sama")
        );
        assert_eq!(
            csrf_error(None, Some("null"), Some("localhost:20129")),
            Some("CSRF: Origin tidak valid")
        );
        // Tanpa Origin (CLI/curl) dan Host kosong: lolos persis JS.
        assert_eq!(csrf_error(None, None, Some("x")), None);
        assert_eq!(csrf_error(None, Some("https://evil.example"), None), None);
        // Userinfo tidak mengecoh host.
        assert_eq!(
            csrf_error(
                None,
                Some("http://localhost:20129@evil.example"),
                Some("localhost:20129")
            ),
            Some("CSRF: Origin tidak sama")
        );
    }

    #[test]
    fn body_shape_klasifikasi() {
        assert!(matches!(
            body_shape(b"{\"name\":\"a\"}"),
            BodyShape::Fields(_)
        ));
        assert!(matches!(body_shape(b"bukan json"), BodyShape::Malformed));
        assert!(matches!(body_shape(b"[1]"), BodyShape::Fallback));
        assert!(matches!(
            body_shape(b"{\"name\":\"a\",\"extra\":1}"),
            BodyShape::Fallback
        ));
        assert!(matches!(body_shape(b"{\"name\":123}"), BodyShape::Fallback));
        assert!(matches!(
            body_shape("{\"name\":\"a\",\"models\":[\"prov/mød\"]}".as_bytes()),
            BodyShape::Fallback
        ));
        assert!(matches!(
            body_shape(b"{\"name\":\"a\",\"models\":[1e21]}"),
            BodyShape::Fallback
        ));
    }

    #[test]
    fn post_put_delete_keputusan() {
        let rows = vec![
            row("c1", "satu", Value::Null, "[\"m1\"]"),
            row(
                "c2",
                "dua",
                Value::Null,
                "[{\"type\":\"combo-ref\",\"combo\":\"satu\"}]",
            ),
        ];
        // POST duplikat exact, tapi beda kapital bukan duplikat.
        assert!(matches!(
            decide_post(&rows, &fields("{\"name\":\"satu\"}"), "x", "t"),
            ComboDecision::Respond(400, _)
        ));
        assert!(matches!(
            decide_post(&rows, &fields("{\"name\":\"SATU\"}"), "x", "t"),
            ComboDecision::Insert { status: 201, .. }
        ));
        // Siklus lewat ref balik.
        assert!(matches!(
            decide_put(
                &rows,
                "c1",
                &fields("{\"models\":[{\"type\":\"combo-ref\",\"combo\":\"dua\"}]}"),
                "t"
            ),
            ComboDecision::Respond(400, _)
        ));
        // Rename/hapus yang dirujuk -> 409.
        assert!(matches!(
            decide_put(&rows, "c1", &fields("{\"name\":\"satu-baru\"}"), "t"),
            ComboDecision::Respond(409, _)
        ));
        assert!(matches!(
            decide_delete(&rows, "c1"),
            ComboDecision::Respond(409, _)
        ));
        assert!(matches!(
            decide_delete(&rows, "c2"),
            ComboDecision::Delete { status: 200, .. }
        ));
        assert!(matches!(
            decide_delete(&rows, "tidak-ada"),
            ComboDecision::Respond(404, _)
        ));
        // Diamond bukan siklus; ref virtual ditolak.
        let diamond = vec![
            row("a", "a", Value::Null, "[\"m\"]"),
            row(
                "b",
                "b",
                Value::Null,
                "[{\"type\":\"combo-ref\",\"combo\":\"a\"}]",
            ),
            row(
                "c",
                "c",
                Value::Null,
                "[{\"type\":\"combo-ref\",\"combo\":\"a\"}]",
            ),
            row("v", "auto/smart", json!("smart"), "[]"),
        ];
        assert!(matches!(
            decide_post(&diamond, &fields("{\"name\":\"d\",\"models\":[{\"type\":\"combo-ref\",\"combo\":\"b\"},{\"type\":\"combo-ref\",\"combo\":\"c\"}]}"), "x", "t"),
            ComboDecision::Insert { .. }
        ));
        assert!(matches!(
            decide_post(&diamond, &fields("{\"name\":\"d\",\"models\":[{\"type\":\"combo-ref\",\"combo\":\"auto/smart\"}]}"), "x", "t"),
            ComboDecision::Respond(400, _)
        ));
    }

    #[test]
    fn uuid_dan_iso_format() {
        let id = uuid_v4();
        assert_eq!(id.len(), 36);
        assert_eq!(&id[14..15], "4");
        assert!(matches!(&id[19..20], "8" | "9" | "a" | "b"));
        assert_ne!(uuid_v4(), uuid_v4());
        assert_eq!(iso_from_ms(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso_from_ms(1_767_225_600_123), "2026-01-01T00:00:00.123Z");
    }
}
