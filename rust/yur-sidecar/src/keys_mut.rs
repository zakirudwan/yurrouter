//! Batch mutasi API Rust #5 (docs/rust-keys-mutation-spec.md):
//! fungsi murni keputusan POST /api/keys create name-only,
//! cermin route + apiKeysRepo.createApiKey +
//! machineId.getConsistentMachineId JS. Batch API #11
//! (docs/rust-keys-put-delete-spec.md): PUT {isActive}
//! baris kanonis dan DELETE tanpa usage, cermin route
//! [id] updateApiKey/deleteApiKey JS. Batch API #18
//! (docs/rust-keys-access-group-template-rules-spec.md):
//! subset PUT diperluas {isActive?, access?, keyGroup?,
//! keyTemplate?, routingRules?} tanpa budget-per-key.
//! I/O (body, auth,
//! transaksi, fallback, notify) di main.rs dan
//! yur_db::keys_writer. Plaintext key hanya hidup di
//! respons 201; hash hanya masuk DB; keduanya tidak
//! pernah dilog / masuk payload invalidasi / di-SELECT
//! jalur PUT/DELETE.

use serde_json::{json, Map, Value};
use yur_db::keys_writer::{KeyRow, KeysDecision};
use yur_db::SqlScalar;

#[derive(Debug, Clone, PartialEq)]
pub enum NameField {
    /// Absen/null/"" — JS `!name` -> 400 deterministik.
    Missing,
    /// String tak kosong, disimpan verbatim (JS tidak trim).
    Text(String),
}

pub enum BodyShape {
    Fallback,
    Malformed,
    Fields(NameField),
}

/// Klasifikasi body POST /api/keys: objek polos kunci
/// subset {name} persis. Kunci asing apa pun (kuota/
/// grup/templat/aturan/access/rpm/tpm/reset — budget-
/// per-key tidak disentuh batch ini) = fallback Node.
/// name tipe lain = fallback (koersi JS/SQLite tidak
/// ditiru). JSON rusak = Malformed (500 generik route).
pub fn body_shape(bytes: &[u8]) -> BodyShape {
    if crate::combos_mut::has_surrogate_escape(bytes)
        || crate::combos_mut::json_depth_bytes(bytes) > 100
    {
        return BodyShape::Fallback;
    }
    let obj = match serde_json::from_slice::<Value>(bytes) {
        Err(_) => return BodyShape::Malformed,
        Ok(Value::Object(map)) => map,
        Ok(_) => return BodyShape::Fallback,
    };
    if obj.keys().any(|k| k != "name") {
        return BodyShape::Fallback;
    }
    match obj.get("name") {
        None | Some(Value::Null) => BodyShape::Fields(NameField::Missing),
        Some(Value::String(s)) if s.is_empty() => BodyShape::Fields(NameField::Missing),
        Some(Value::String(s)) => BodyShape::Fields(NameField::Text(s.clone())),
        Some(_) => BodyShape::Fallback,
    }
}

/// base64url tanpa padding, persis
/// `Buffer.toString("base64url")` Node.
pub fn base64url_nopad(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b = [
            chunk[0] as u32,
            *chunk.get(1).unwrap_or(&0) as u32,
            *chunk.get(2).unwrap_or(&0) as u32,
        ];
        let n = (b[0] << 16) | (b[1] << 8) | b[2];
        out.push(ALPHABET[(n >> 18) as usize & 63] as char);
        out.push(ALPHABET[(n >> 12) as usize & 63] as char);
        if chunk.len() > 1 {
            out.push(ALPHABET[(n >> 6) as usize & 63] as char);
        }
        if chunk.len() > 2 {
            out.push(ALPHABET[n as usize & 63] as char);
        }
    }
    out
}

/// Key plaintext baru persis createApiKey JS:
/// `sk-yur-` + 32 byte OS CSPRNG base64url (43 karakter).
/// Gagal entropi = None = fallback Node sebelum tulis;
/// tidak ada cadangan lemah untuk secret.
pub fn generate_key() -> Option<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).ok()?;
    Some(format!("sk-yur-{}", base64url_nopad(&bytes)))
}

/// machineId persis getConsistentMachineId JS dari isi
/// file machine-id mentah: trim ECMAScript, salt kosong
/// = default `endpoint-proxy-salt` (cermin `||` JS),
/// sha256hex(raw + salt) 16 karakter pertama. Isi
/// kosong sesudah trim = None (fallback: JS yang
/// membuat raw id + menulis file).
pub fn machine_id_from_raw(raw_file_text: &str, salt: &str) -> Option<String> {
    let raw = crate::nodes_pools_mut::js_trim(raw_file_text);
    if raw.is_empty() {
        return None;
    }
    let salt = if salt.is_empty() {
        "endpoint-proxy-salt"
    } else {
        salt
    };
    let hash = yur_db::hash_api_key(&format!("{raw}{salt}"));
    Some(hash[..16].to_string())
}

/// Audit Node sesudah COMMIT mutasi key (apiKeysRepo
/// recordAuditEvent). Tanpa key/hash/machineId/nilai
/// isActive.
#[derive(Debug, Clone, PartialEq)]
pub enum Invalidation {
    Created {
        id: String,
        name: String,
    },
    /// fields: subhimpunan terurut rute dari
    /// [isActive, access, keyGroup, keyTemplate,
    /// routingRules] (batch #18; validator Node ketat).
    Updated {
        id: String,
        fields: Vec<&'static str>,
    },
    Deleted {
        id: String,
    },
}

impl Invalidation {
    /// Payload v1 endpoint internal Node, kunci persis
    /// per type (validator Node ketat).
    pub fn payload(&self, event_id: &str) -> Value {
        match self {
            Invalidation::Created { id, name } => json!({
                "v": 1,
                "eventId": event_id,
                "type": "api_key.created",
                "id": id,
                "name": name,
            }),
            Invalidation::Updated { id, fields } => json!({
                "v": 1,
                "eventId": event_id,
                "type": "api_key.updated",
                "id": id,
                "fields": fields,
            }),
            Invalidation::Deleted { id } => json!({
                "v": 1,
                "eventId": event_id,
                "type": "api_key.deleted",
                "id": id,
            }),
        }
    }
}

/// Batas nama payload invalidasi (validator Node); lebih
/// = fallback supaya audit tidak hilang diam-diam.
const MAX_AUDIT_NAME_UTF16: usize = 4000;

/// POST /api/keys subset aman. Urutan JS: cek name dulu
/// (400), baru machineId + buat key — jadi machine_id/
/// plaintext None (file hilang/entropi gagal) hanya
/// fallback sesudah name sah. `new_id`/`now` pemanggil.
pub fn decide_post(
    name: &NameField,
    machine_id: Option<&str>,
    plaintext_key: Option<&str>,
    new_id: &str,
    now: &str,
) -> (KeysDecision, Option<Invalidation>) {
    let NameField::Text(name) = name else {
        return (
            KeysDecision::Respond(400, json!({ "error": "Name is required" })),
            None,
        );
    };
    if name.encode_utf16().count() > MAX_AUDIT_NAME_UTF16 {
        return (KeysDecision::Fallback, None);
    }
    let (Some(machine_id), Some(plaintext_key)) = (machine_id, plaintext_key) else {
        return (KeysDecision::Fallback, None);
    };
    let hash = yur_db::hash_api_key(plaintext_key);
    // Urutan kunci respons persis route JS.
    let mut body = Map::new();
    body.insert("key".into(), json!(plaintext_key));
    body.insert("name".into(), json!(name));
    body.insert("id".into(), json!(new_id));
    body.insert("machineId".into(), json!(machine_id));
    (
        KeysDecision::InsertKey {
            id: new_id.to_string(),
            key_column: format!("hash:{hash}"),
            name: name.clone(),
            machine_id: machine_id.to_string(),
            created_at: now.to_string(),
            key_hash: hash,
            key_prefix: plaintext_key.chars().take(12).collect(),
            status: 201,
            body: Value::Object(body),
        },
        Some(Invalidation::Created {
            id: new_id.to_string(),
            name: name.clone(),
        }),
    )
}

/// Patch PUT mentah subset batch #18: nilai field apa
/// adanya; validasi per field di decide_put sesudah cek
/// baris ada (404 JS mendahului 400).
pub struct PutPatch {
    fields: Map<String, Value>,
}

impl PutPatch {
    /// Nama templat yang perlu dicek keberadaannya di
    /// transaksi writer: hanya keyTemplate string tak
    /// kosong (null/"" = lepas, tipe lain = 400 rute).
    pub fn template_name(&self) -> Option<&str> {
        match self.fields.get("keyTemplate") {
            Some(Value::String(s)) if !s.is_empty() => Some(s),
            _ => None,
        }
    }
}

pub enum PutShape {
    Fallback,
    Malformed,
    Patch(PutPatch),
}

/// Klasifikasi body PUT /api/keys/:id batch #18: objek
/// polos kunci subset {isActive, access, keyGroup,
/// keyTemplate, routingRules}, minimal satu kunci.
/// Kunci asing apa pun (kuota/reset/rpm/tpm/name/
/// machineId — budget-per-key tidak disentuh) =
/// fallback Node. {} / non-objek / isActive bukan
/// boolean = fallback (koersi + audit fields:[] JS
/// tidak ditiru; Node menjalankan urutan 404/400-nya).
/// Escape surrogate / nesting >100 / overflow eksponen
/// (1e999 = Infinity JS) = fallback. JSON rusak =
/// Malformed (500 generik route, mendahului cek id
/// persis JS).
pub fn put_body_shape(bytes: &[u8]) -> PutShape {
    let overflow = std::str::from_utf8(bytes)
        .map(crate::models_read::has_overflow_exponent)
        .unwrap_or(false);
    if overflow
        || crate::combos_mut::has_surrogate_escape(bytes)
        || crate::combos_mut::json_depth_bytes(bytes) > 100
    {
        return PutShape::Fallback;
    }
    let obj = match serde_json::from_slice::<Value>(bytes) {
        Err(_) => return PutShape::Malformed,
        Ok(Value::Object(map)) => map,
        Ok(_) => return PutShape::Fallback,
    };
    if obj.is_empty()
        || obj.keys().any(|k| {
            !matches!(
                k.as_str(),
                "isActive" | "access" | "keyGroup" | "keyTemplate" | "routingRules"
            )
        })
    {
        return PutShape::Fallback;
    }
    if let Some(active) = obj.get("isActive") {
        if !active.is_boolean() {
            return PutShape::Fallback;
        }
    }
    PutShape::Patch(PutPatch { fields: obj })
}

/// Batas id payload invalidasi (validator Node); lebih =
/// fallback supaya audit tidak hilang diam-diam.
const MAX_AUDIT_ID_UTF16: usize = 400;

fn audit_id_ok(id: &str) -> bool {
    !id.is_empty() && id.encode_utf16().count() <= MAX_AUDIT_ID_UTF16
}

const MAX_SAFE_INT: i64 = 9_007_199_254_740_991;

fn text_or_null(v: &SqlScalar) -> Option<Value> {
    match v {
        SqlScalar::Null => Some(Value::Null),
        SqlScalar::Text(s) => Some(json!(s)),
        _ => None,
    }
}

/// Kolom integer-atau-null yang ditulis ulang JS apa
/// adanya (rpm/tpm/kuota): hanya NULL / integer aman
/// yang presisinya utuh di number JS.
fn safe_int_or_null(v: &SqlScalar) -> Option<Value> {
    match v {
        SqlScalar::Null => Some(Value::Null),
        SqlScalar::Integer(n) if n.unsigned_abs() <= MAX_SAFE_INT as u64 => Some(json!(n)),
        _ => None,
    }
}

/// Access kanonis: penulisan ulang keyAccessToColumns(
/// keyAccessFromColumns(...)) JS identik dengan kolom
/// sekarang. Restricted: allow daftar string ASCII yang
/// sudah ter-normalize (trim JS = dirinya, tak kosong,
/// dedupe case-insensitive) dan serialisasi kanonisnya
/// identik byte-per-byte; karakter kontrol ditolak
/// (escape \b/\f JSON.stringify vs serde beda).
fn canonical_access(restricted: &SqlScalar, allow: &SqlScalar) -> Option<Value> {
    match (restricted, allow) {
        (SqlScalar::Integer(0), SqlScalar::Text(s)) if s == "[]" => {
            Some(json!({"restricted": false, "allow": []}))
        }
        (SqlScalar::Integer(1), SqlScalar::Text(s)) => {
            let parsed: Value = serde_json::from_str(s).ok()?;
            let entries = parsed.as_array()?;
            let mut seen: Vec<String> = Vec::new();
            for entry in entries {
                let entry = entry.as_str()?;
                if !entry.is_ascii()
                    || entry.bytes().any(|b| b < 0x20)
                    || entry.is_empty()
                    || crate::nodes_pools_mut::js_trim(entry) != entry
                {
                    return None;
                }
                let lower = entry.to_ascii_lowercase();
                if seen.contains(&lower) {
                    return None;
                }
                seen.push(lower);
            }
            if serde_json::to_string(&parsed).ok()? != *s {
                return None;
            }
            Some(json!({"restricted": true, "allow": entries}))
        }
        _ => None,
    }
}

/// Angka di routingRules kanonis: integer aman saja
/// (f64 1.0/1e21 dan integer raksasa ditulis ulang JS
/// berbeda dari serialisasi serde).
fn canonical_numbers(v: &Value) -> bool {
    match v {
        Value::Number(n) => n
            .as_i64()
            .is_some_and(|i| i.unsigned_abs() <= MAX_SAFE_INT as u64),
        Value::String(s) => !s.chars().any(|c| (c as u32) < 0x20),
        Value::Array(items) => items.iter().all(canonical_numbers),
        Value::Object(map) => map
            .iter()
            .all(|(k, val)| !k.chars().any(|c| (c as u32) < 0x20) && canonical_numbers(val)),
        _ => true,
    }
}

/// routingRules kanonis: NULL, atau TEXT parse truthy
/// yang JSON.stringify JS-nya (urutan kunci integer-like
/// termasuk) identik byte-per-byte dengan isi kolom.
fn canonical_routing_rules(v: &SqlScalar) -> Option<Value> {
    match v {
        SqlScalar::Null => Some(Value::Null),
        SqlScalar::Text(s) => {
            if crate::combos_mut::json_depth_bytes(s.as_bytes()) > 100 {
                return None;
            }
            let parsed: Value = serde_json::from_str(s).ok()?;
            // Falsy JS (null/false/0/"") ditulis ulang NULL.
            let truthy = match &parsed {
                Value::Null | Value::Bool(false) => false,
                Value::Number(n) => n.as_f64() != Some(0.0),
                Value::String(t) => !t.is_empty(),
                _ => true,
            };
            if !truthy || !canonical_numbers(&parsed) {
                return None;
            }
            let ordered = crate::api::js_ordered(&parsed);
            if serde_json::to_string(&ordered).ok()? != *s {
                return None;
            }
            Some(ordered)
        }
        _ => None,
    }
}

/// Hasil validasi patch PUT batch #18 (urutan rute JS).
/// None luar = field absen; None dalam = nilai null JS.
#[derive(Default)]
struct ValidatedPatch {
    is_active: Option<bool>,
    /// (restricted, allow ternormalisasi validate JS).
    access: Option<(bool, Vec<String>)>,
    key_group: Option<Option<String>>,
    key_template: Option<Option<String>>,
    routing_rules: Option<Option<Value>>,
}

enum ValidateError {
    /// 400/404 deterministik persis JS.
    Respond(u16, String),
    /// Bentuk tak dicerminkan: fallback Node.
    Fallback,
}

fn bad_request(msg: impl Into<String>) -> ValidateError {
    ValidateError::Respond(400, msg.into())
}

/// validateKeyAccessInput + normalizeAllowList JS
/// (keyAccess.js; batas 200/256 konstanta keyAccess).
/// Entri ter-trim non-ASCII/kontrol = Fallback
/// (toLowerCase Unicode + escape JSON.stringify beda).
fn validate_access(input: &Value) -> Result<(bool, Vec<String>), ValidateError> {
    let Some(obj) = input.as_object() else {
        return Err(bad_request(
            "access must be an object { restricted, allow }",
        ));
    };
    // Urutan Object.keys JS: integer-like dulu numerik.
    let ordered = crate::api::js_ordered(input);
    let extra: Vec<&str> = ordered
        .as_object()
        .map(|map| {
            map.keys()
                .map(String::as_str)
                .filter(|k| *k != "restricted" && *k != "allow")
                .collect()
        })
        .unwrap_or_default();
    if !extra.is_empty() {
        return Err(bad_request(format!(
            "access: unexpected field(s) {}",
            extra.join(", ")
        )));
    }
    let Some(restricted) = obj.get("restricted").and_then(Value::as_bool) else {
        return Err(bad_request("access.restricted must be a boolean"));
    };
    let allow: Vec<&str> = match obj.get("allow") {
        None => Vec::new(),
        Some(Value::Array(items)) => {
            let mut entries = Vec::with_capacity(items.len());
            for item in items {
                let Some(entry) = item.as_str() else {
                    return Err(bad_request("access.allow must be an array of strings"));
                };
                entries.push(entry);
            }
            entries
        }
        Some(_) => return Err(bad_request("access.allow must be an array of strings")),
    };
    if allow.len() > 200 {
        return Err(bad_request("access.allow has more than 200 entries"));
    }
    let trimmed: Vec<&str> = allow
        .iter()
        .map(|entry| crate::templates_mut::js_trim(entry))
        .collect();
    if trimmed
        .iter()
        .any(|entry| entry.encode_utf16().count() > 256)
    {
        return Err(bad_request(
            "access.allow entries must be at most 256 characters",
        ));
    }
    if trimmed
        .iter()
        .any(|entry| !entry.is_ascii() || entry.bytes().any(|b| b < 0x20))
    {
        return Err(ValidateError::Fallback);
    }
    // normalizeAllowList: buang kosong, dedupe
    // case-insensitive, ejaan pertama menang.
    let mut seen: Vec<String> = Vec::new();
    let mut normalized: Vec<String> = Vec::new();
    for entry in trimmed {
        if entry.is_empty() {
            continue;
        }
        let lower = entry.to_ascii_lowercase();
        if seen.contains(&lower) {
            continue;
        }
        seen.push(lower);
        normalized.push(entry.to_string());
    }
    Ok((restricted, normalized))
}

/// String routingRules ternormalisasi mengandung
/// karakter kontrol: JSON.stringify JS escape \b/\f
/// beda byte dari serde -> fallback.
fn rules_have_control(v: &Value) -> bool {
    match v {
        Value::String(s) => s.chars().any(|c| (c as u32) < 0x20),
        Value::Array(items) => items.iter().any(rules_have_control),
        Value::Object(map) => map.values().any(rules_have_control),
        _ => false,
    }
}

/// Validasi patch urutan rute JS: access -> keyGroup ->
/// keyTemplate (termasuk 404 templat) -> routingRules.
/// template_exists dari writer (transaksi sama); None =
/// tidak pasti = fallback tepat di titik cek templat.
fn validate_patch(
    patch: &PutPatch,
    template_exists: Option<bool>,
) -> Result<ValidatedPatch, ValidateError> {
    let fields = &patch.fields;
    let mut out = ValidatedPatch::default();
    if let Some(active) = fields.get("isActive") {
        // Bentuk body sudah memastikan boolean.
        out.is_active = active.as_bool();
    }
    if let Some(access) = fields.get("access") {
        out.access = Some(validate_access(access)?);
    }
    if let Some(group) = fields.get("keyGroup") {
        out.key_group = Some(match group {
            Value::Null => None,
            Value::String(s) => {
                let trimmed = crate::templates_mut::js_trim(s);
                if trimmed.is_empty() {
                    return Err(bad_request("keyGroup harus berupa string atau null"));
                }
                Some(trimmed.to_string())
            }
            _ => return Err(bad_request("keyGroup harus berupa string atau null")),
        });
    }
    if let Some(template) = fields.get("keyTemplate") {
        out.key_template = Some(match template {
            Value::Null => None,
            Value::String(s) if s.is_empty() => None,
            Value::String(s) => match template_exists {
                Some(true) => Some(s.clone()),
                Some(false) => {
                    return Err(ValidateError::Respond(
                        404,
                        format!("templat \"{s}\" tidak ada"),
                    ))
                }
                None => return Err(ValidateError::Fallback),
            },
            _ => return Err(bad_request("keyTemplate harus berupa string atau null")),
        });
    }
    if let Some(rules) = fields.get("routingRules") {
        use crate::templates_mut::RulesError;
        let value = match crate::templates_mut::validate_rules(rules) {
            Ok(value) => value,
            Err(RulesError::BadRequest(msg)) => return Err(bad_request(msg)),
            Err(RulesError::Fallback) => return Err(ValidateError::Fallback),
        };
        if value.as_ref().is_some_and(rules_have_control) {
            return Err(ValidateError::Fallback);
        }
        out.routing_rules = Some(value);
    }
    Ok(out)
}

/// Respons {key: rowToKey} PUT batch #18: kolom di luar
/// patch kanonis (penulisan-ulang penuh updateApiKey JS
/// identik), kolom patch memakai nilai baru. None =
/// non-kanonis di luar patch = fallback Node. Urutan
/// kunci persis rowToKey JS; tanpa quotaUsage, key
/// selalu null, secret tidak pernah dibaca.
fn canonical_key_response(row: &KeyRow, id: &str, patch: &ValidatedPatch) -> Option<Value> {
    if row.get("id") != &SqlScalar::Text(id.to_string()) {
        return None;
    }
    let group = |name: &str| -> Option<Value> {
        match row.get(name) {
            SqlScalar::Null => Some(Value::Null),
            SqlScalar::Text(s) if !s.is_empty() => Some(json!(s)),
            _ => None,
        }
    };
    let prefix = match row.get("keyPrefix") {
        // Kosong = derivasi JS membaca kolom key legacy
        // plaintext; Rust tidak membaca secret -> fallback.
        SqlScalar::Text(s) if !s.is_empty() => json!(s),
        _ => return None,
    };
    let must_rotate = match row.get("mustRotate") {
        SqlScalar::Null => false,
        SqlScalar::Integer(n) => *n == 1,
        _ => return None,
    };
    // isActive absen: kolom lama wajib 0/1 (junk ditulis
    // ulang JS jadi 0); ada di patch: ditimpa boolean.
    let active = match patch.is_active {
        Some(active) => active,
        None => match row.get("isActive") {
            SqlScalar::Integer(0) => false,
            SqlScalar::Integer(1) => true,
            _ => return None,
        },
    };
    let access = match &patch.access {
        Some((restricted, allow)) => json!({
            "restricted": restricted,
            // keyAccessToColumns membuang allow bila
            // unrestricted; respons rowToKey "[]".
            "allow": if *restricted { json!(allow) } else { json!([]) },
        }),
        None => canonical_access(row.get("accessRestricted"), row.get("accessAllow"))?,
    };
    let key_group = match &patch.key_group {
        Some(value) => json!(value),
        None => group("keyGroup")?,
    };
    let key_template = match &patch.key_template {
        Some(value) => json!(value),
        None => group("keyTemplate")?,
    };
    let routing_rules = match &patch.routing_rules {
        Some(value) => json!(value),
        None => canonical_routing_rules(row.get("routingRules"))?,
    };
    let mut key = Map::new();
    key.insert("id".into(), json!(id));
    key.insert("key".into(), Value::Null);
    key.insert("name".into(), text_or_null(row.get("name"))?);
    key.insert("machineId".into(), text_or_null(row.get("machineId"))?);
    key.insert("isActive".into(), json!(active));
    key.insert("createdAt".into(), text_or_null(row.get("createdAt"))?);
    key.insert("access".into(), access);
    key.insert("rpmLimit".into(), safe_int_or_null(row.get("rpmLimit"))?);
    key.insert("tpmLimit".into(), safe_int_or_null(row.get("tpmLimit"))?);
    key.insert("keyGroup".into(), key_group);
    key.insert("keyTemplate".into(), key_template);
    key.insert("routingRules".into(), routing_rules);
    for field in [
        "quotaTokenDaily",
        "quotaTokenMonthly",
        "quotaUsdDailyMicro",
        "quotaUsdMonthlyMicro",
        "quotaIdrDaily",
        "quotaIdrMonthly",
    ] {
        key.insert(field.into(), safe_int_or_null(row.get(field))?);
    }
    key.insert("keyPrefix".into(), prefix);
    key.insert("mustRotate".into(), json!(must_rotate));
    Some(json!({ "key": Value::Object(key) }))
}

/// PUT /api/keys/:id subset batch #18 atas baris
/// terkunci writer. Urutan JS: tidak ada = 404 sebelum
/// validasi field; validasi access/grup/templat/aturan;
/// baris non-kanonis di luar patch / id kepanjangan =
/// fallback Node. Audit fields urutan rute.
pub fn decide_put(
    row: Option<&KeyRow>,
    template_exists: Option<bool>,
    id: &str,
    patch: &PutPatch,
) -> (KeysDecision, Option<Invalidation>) {
    if !audit_id_ok(id) {
        return (KeysDecision::Fallback, None);
    }
    let Some(row) = row else {
        return (
            KeysDecision::Respond(404, json!({ "error": "Key not found" })),
            None,
        );
    };
    let validated = match validate_patch(patch, template_exists) {
        Ok(validated) => validated,
        Err(ValidateError::Respond(status, msg)) => {
            return (KeysDecision::Respond(status, json!({ "error": msg })), None)
        }
        Err(ValidateError::Fallback) => return (KeysDecision::Fallback, None),
    };
    let Some(body) = canonical_key_response(row, id, &validated) else {
        return (KeysDecision::Fallback, None);
    };
    let mut set: Vec<(&'static str, SqlScalar)> = Vec::new();
    let mut fields: Vec<&'static str> = Vec::new();
    if let Some(active) = validated.is_active {
        fields.push("isActive");
        set.push(("isActive", SqlScalar::Integer(active as i64)));
    }
    if let Some((restricted, allow)) = &validated.access {
        fields.push("access");
        set.push(("accessRestricted", SqlScalar::Integer(*restricted as i64)));
        let stored = if *restricted {
            serde_json::to_string(allow).unwrap_or_else(|_| "[]".into())
        } else {
            "[]".into()
        };
        set.push(("accessAllow", SqlScalar::Text(stored)));
    }
    if let Some(group) = &validated.key_group {
        fields.push("keyGroup");
        set.push((
            "keyGroup",
            group.clone().map_or(SqlScalar::Null, SqlScalar::Text),
        ));
    }
    if let Some(template) = &validated.key_template {
        fields.push("keyTemplate");
        set.push((
            "keyTemplate",
            template.clone().map_or(SqlScalar::Null, SqlScalar::Text),
        ));
    }
    if let Some(rules) = &validated.routing_rules {
        fields.push("routingRules");
        set.push((
            "routingRules",
            match rules {
                Some(value) => {
                    SqlScalar::Text(serde_json::to_string(value).unwrap_or_else(|_| "null".into()))
                }
                None => SqlScalar::Null,
            },
        ));
    }
    (
        KeysDecision::UpdatePatch {
            id: id.to_string(),
            set,
            status: 200,
            body,
        },
        Some(Invalidation::Updated {
            id: id.to_string(),
            fields,
        }),
    )
}

/// DELETE /api/keys/:id atas baris terkunci writer.
/// Writer yang memastikan usage nol sebelum eksekusi/
/// 404; usage ada = fallback di writer.
pub fn decide_delete(row: Option<&KeyRow>, id: &str) -> (KeysDecision, Option<Invalidation>) {
    if !audit_id_ok(id) {
        return (KeysDecision::Fallback, None);
    }
    match row {
        Some(_) => (
            KeysDecision::DeleteKey {
                id: id.to_string(),
                status: 200,
                body: json!({ "message": "Key deleted successfully" }),
            },
            Some(Invalidation::Deleted { id: id.to_string() }),
        ),
        None => (
            KeysDecision::DeleteMissing {
                status: 404,
                body: json!({ "error": "Key not found" }),
            },
            None,
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fields(json_text: &str) -> NameField {
        match body_shape(json_text.as_bytes()) {
            BodyShape::Fields(f) => f,
            _ => panic!("harus Fields: {json_text}"),
        }
    }

    const NOW: &str = "2026-12-18T00:00:00.000Z";
    const UUID: &str = "123e4567-e89b-42d3-a456-426614174000";
    // Key contoh sintetis untuk tes bentuk saja.
    const KEY: &str = "sk-yur-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

    #[test]
    fn body_shape_klasifikasi() {
        assert_eq!(fields("{\"name\":\"a\"}"), NameField::Text("a".into()));
        // Whitespace saja sah + verbatim (JS tidak trim).
        assert_eq!(fields("{\"name\":\"   \"}"), NameField::Text("   ".into()));
        for missing in ["{}", "{\"name\":null}", "{\"name\":\"\"}"] {
            assert_eq!(fields(missing), NameField::Missing, "{missing}");
        }
        assert!(matches!(body_shape(b"{rusak"), BodyShape::Malformed));
        assert!(matches!(body_shape(b""), BodyShape::Malformed));
        for bad in [
            "{\"name\":\"a\",\"quotaTokenDaily\":100}",
            "{\"name\":\"a\",\"keyGroup\":\"g\"}",
            "{\"name\":\"a\",\"keyTemplate\":\"t\"}",
            "{\"name\":\"a\",\"routingRules\":{}}",
            "{\"name\":\"a\",\"access\":{\"restricted\":true,\"allow\":[]}}",
            "{\"name\":\"a\",\"resetQuotaUsage\":true}",
            "{\"name\":\"a\",\"extra\":1}",
            "{\"name\":123}",
            "{\"name\":0}",
            "{\"name\":true}",
            "{\"name\":false}",
            "{\"name\":{}}",
            "{\"name\":[]}",
            "[1]",
            "null",
            "\"teks\"",
            "123",
            "{\"name\":\"\\ud800\"}",
        ] {
            assert!(
                matches!(body_shape(bad.as_bytes()), BodyShape::Fallback),
                "harus fallback: {bad}"
            );
        }
    }

    #[test]
    fn base64url_vektor_js() {
        // Buffer.from(bytes).toString("base64url") Node.
        assert_eq!(base64url_nopad(&[]), "");
        assert_eq!(base64url_nopad(&[0]), "AA");
        assert_eq!(base64url_nopad(&[0, 0]), "AAA");
        assert_eq!(base64url_nopad(&[0u8; 32]), "A".repeat(43));
        assert_eq!(base64url_nopad(&[251, 255, 254]), "-__-");
        assert_eq!(base64url_nopad(b"hello?"), "aGVsbG8_");
        assert_eq!(base64url_nopad(&[255u8; 32]).len(), 43);
    }

    #[test]
    fn generate_key_format_sk_yur() {
        let a = generate_key().expect("entropi OS");
        let b = generate_key().expect("entropi OS");
        for k in [&a, &b] {
            assert_eq!(k.len(), 7 + 43);
            assert!(k.starts_with("sk-yur-"));
            assert!(k[7..]
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_'));
        }
        assert_ne!(a, b);
    }

    #[test]
    fn machine_id_salt_dan_trim_js() {
        let def = machine_id_from_raw("golden-machine\n", "").expect("default salt");
        assert_eq!(def.len(), 16);
        assert!(def.bytes().all(|c| c.is_ascii_hexdigit()));
        // Salt kosong = default eksplisit; salt kustom beda.
        assert_eq!(
            machine_id_from_raw("golden-machine", "endpoint-proxy-salt"),
            Some(def.clone())
        );
        assert_ne!(
            machine_id_from_raw("golden-machine", "salt-lain"),
            Some(def)
        );
        // Trim ECMAScript: U+FEFF ter-trim, U+0085 tidak.
        assert_eq!(
            machine_id_from_raw("\u{FEFF}golden-machine\u{3000}", ""),
            machine_id_from_raw("golden-machine", "")
        );
        assert_ne!(
            machine_id_from_raw("\u{0085}golden-machine", ""),
            machine_id_from_raw("golden-machine", "")
        );
        assert_eq!(machine_id_from_raw("  \n", ""), None);
        assert_eq!(machine_id_from_raw("", ""), None);
    }

    #[test]
    fn decide_post_sukses_hash_tidak_di_respons() {
        let (decision, inv) = decide_post(
            &NameField::Text("  Kunci  ".into()),
            Some("m1234567890abcde"),
            Some(KEY),
            UUID,
            NOW,
        );
        let KeysDecision::InsertKey {
            key_column,
            name,
            key_hash,
            key_prefix,
            status,
            body,
            ..
        } = decision
        else {
            panic!("harus InsertKey");
        };
        assert_eq!(status, 201);
        assert_eq!(name, "  Kunci  ");
        assert_eq!(key_prefix, "sk-yur-AAAAA");
        assert_eq!(key_hash, yur_db::hash_api_key(KEY));
        assert_eq!(key_column, format!("hash:{key_hash}"));
        assert_eq!(
            body.to_string(),
            format!(
                "{{\"key\":\"{KEY}\",\"name\":\"  Kunci  \",\"id\":\"{UUID}\",\"machineId\":\"m1234567890abcde\"}}"
            )
        );
        // Hash tidak keluar di respons maupun invalidasi.
        assert!(!body.to_string().contains(&key_hash));
        let payload = inv.expect("audit").payload("evt-1");
        assert_eq!(
            payload,
            json!({"v": 1, "eventId": "evt-1", "type": "api_key.created",
                   "id": UUID, "name": "  Kunci  "})
        );
        assert!(!payload.to_string().contains(KEY));
        assert!(!payload.to_string().contains(&key_hash));
    }

    #[test]
    fn decide_post_urutan_400_dulu_fallback_kemudian() {
        // Name hilang: 400 walau machineId/entropi absen.
        let (decision, inv) = decide_post(&NameField::Missing, None, None, UUID, NOW);
        assert!(matches!(&decision, KeysDecision::Respond(400, b)
            if b == &json!({"error": "Name is required"})));
        assert!(inv.is_none());
        // Name sah tapi machineId/key absen: fallback.
        for (machine, key) in [(None, Some(KEY)), (Some("m"), None), (None, None)] {
            let (decision, _) = decide_post(&NameField::Text("a".into()), machine, key, UUID, NOW);
            assert!(matches!(decision, KeysDecision::Fallback));
        }
        // Nama kepanjangan: fallback (audit tidak hilang).
        let long = NameField::Text("n".repeat(4001));
        assert!(matches!(
            decide_post(&long, Some("m"), Some(KEY), UUID, NOW).0,
            KeysDecision::Fallback
        ));
        let max = NameField::Text("n".repeat(4000));
        assert!(matches!(
            decide_post(&max, Some("m"), Some(KEY), UUID, NOW).0,
            KeysDecision::InsertKey { .. }
        ));
    }

    fn patch(json_text: &str) -> PutPatch {
        match put_body_shape(json_text.as_bytes()) {
            PutShape::Patch(patch) => patch,
            _ => panic!("harus Patch: {json_text}"),
        }
    }

    fn put(
        row: &KeyRow,
        body: &str,
        template_exists: Option<bool>,
    ) -> (KeysDecision, Option<Invalidation>) {
        decide_put(Some(row), template_exists, "k1", &patch(body))
    }

    fn expect_respond(decision: &KeysDecision, status: u16, msg: &str) {
        assert!(
            matches!(decision, KeysDecision::Respond(s, b)
                if *s == status && b == &json!({"error": msg})),
            "harus Respond {status} {msg}"
        );
    }

    #[test]
    fn put_body_shape_klasifikasi() {
        for ok in [
            "{\"isActive\":true}",
            "{\"access\":{\"restricted\":false,\"allow\":[]}}",
            "{\"keyGroup\":\"g\"}",
            "{\"keyTemplate\":null}",
            "{\"routingRules\":null}",
            "{\"routingRules\":{\"maxPower\":5},\"keyGroup\":\"g\",\
             \"isActive\":false,\"access\":{\"restricted\":true}}",
        ] {
            assert!(
                matches!(put_body_shape(ok.as_bytes()), PutShape::Patch(_)),
                "harus Patch: {ok}"
            );
        }
        // template_name hanya string tak kosong.
        assert_eq!(
            patch("{\"keyTemplate\":\"alpha\"}").template_name(),
            Some("alpha")
        );
        assert_eq!(patch("{\"keyTemplate\":\"\"}").template_name(), None);
        assert_eq!(patch("{\"keyTemplate\":null}").template_name(), None);
        assert_eq!(patch("{\"keyTemplate\":7}").template_name(), None);
        assert!(matches!(put_body_shape(b"{rusak"), PutShape::Malformed));
        assert!(matches!(put_body_shape(b""), PutShape::Malformed));
        for bad in [
            "{}",
            "{\"isActive\":1}",
            "{\"isActive\":\"true\"}",
            "{\"isActive\":null}",
            // Budget-per-key + field lain tetap Node.
            "{\"access\":{\"restricted\":false},\"quotaTokenDaily\":100}",
            "{\"keyGroup\":\"g\",\"quotaIdrMonthly\":null}",
            "{\"keyTemplate\":\"t\",\"resetQuotaUsage\":true}",
            "{\"routingRules\":{},\"rpmLimit\":60}",
            "{\"isActive\":true,\"tpmLimit\":60}",
            "{\"isActive\":true,\"name\":\"x\"}",
            "{\"isActive\":true,\"machineId\":\"m\"}",
            "{\"isActive\":true,\"extra\":1}",
            "null",
            "[{\"isActive\":true}]",
            "\"teks\"",
            "123",
            "{\"keyGroup\":\"\\ud800\"}",
            // Overflow = Infinity JS, bukan 500 serde.
            "{\"routingRules\":{\"maxPower\":1e999}}",
            "{\"isActive\":1e999}",
        ] {
            assert!(
                matches!(put_body_shape(bad.as_bytes()), PutShape::Fallback),
                "harus fallback: {bad}"
            );
        }
    }

    fn canonical_row() -> Vec<(&'static str, SqlScalar)> {
        use SqlScalar::{Integer, Null, Text};
        vec![
            ("id", Text("k1".into())),
            ("name", Text("Kunci".into())),
            ("machineId", Text("m1".into())),
            ("isActive", Integer(1)),
            ("createdAt", Text("2026-12-18T00:00:00.000Z".into())),
            ("accessRestricted", Integer(1)),
            ("accessAllow", Text("[\"gpt-5\",\"claude\"]".into())),
            ("rpmLimit", Integer(60)),
            ("tpmLimit", Null),
            ("keyGroup", Text("grup-a".into())),
            ("keyTemplate", Null),
            ("routingRules", Text("{\"2\":2,\"b\":1}".into())),
            ("quotaTokenDaily", Integer(1000)),
            ("quotaTokenMonthly", Null),
            ("quotaUsdDailyMicro", Null),
            ("quotaUsdMonthlyMicro", Null),
            ("quotaIdrDaily", Integer(50000)),
            ("quotaIdrMonthly", Null),
            ("keyPrefix", Text("sk-yur-abcde".into())),
            ("mustRotate", Integer(1)),
        ]
    }

    fn row_with(name: &'static str, value: SqlScalar) -> KeyRow {
        let mut cols = canonical_row();
        for col in cols.iter_mut() {
            if col.0 == name {
                col.1 = value.clone();
            }
        }
        KeyRow::from_pairs(cols)
    }

    #[test]
    fn decide_put_kanonis_respons_row_to_key_persis() {
        let row = KeyRow::from_pairs(canonical_row());
        let (decision, inv) = put(&row, "{\"isActive\":false}", None);
        let KeysDecision::UpdatePatch {
            set, status, body, ..
        } = decision
        else {
            panic!("harus UpdatePatch");
        };
        assert_eq!(status, 200);
        assert_eq!(set, vec![("isActive", SqlScalar::Integer(0))]);
        // Urutan kunci + isi persis rowToKey JS (tanpa
        // quotaUsage, key null, kuota dipertahankan).
        assert_eq!(
            body.to_string(),
            "{\"key\":{\"id\":\"k1\",\"key\":null,\"name\":\"Kunci\",\
             \"machineId\":\"m1\",\"isActive\":false,\
             \"createdAt\":\"2026-12-18T00:00:00.000Z\",\
             \"access\":{\"restricted\":true,\"allow\":[\"gpt-5\",\"claude\"]},\
             \"rpmLimit\":60,\"tpmLimit\":null,\"keyGroup\":\"grup-a\",\
             \"keyTemplate\":null,\"routingRules\":{\"2\":2,\"b\":1},\
             \"quotaTokenDaily\":1000,\"quotaTokenMonthly\":null,\
             \"quotaUsdDailyMicro\":null,\"quotaUsdMonthlyMicro\":null,\
             \"quotaIdrDaily\":50000,\"quotaIdrMonthly\":null,\
             \"keyPrefix\":\"sk-yur-abcde\",\"mustRotate\":true}}"
        );
        assert_eq!(
            inv.expect("audit").payload("evt-2"),
            json!({"v": 1, "eventId": "evt-2", "type": "api_key.updated",
                   "id": "k1", "fields": ["isActive"]})
        );
        // Tidak ada = 404 mendahului validasi field;
        // id kepanjangan = fallback.
        let (decision, inv) = decide_put(
            None,
            None,
            "tidak-ada",
            &patch("{\"access\":{\"restricted\":\"x\"}}"),
        );
        expect_respond(&decision, 404, "Key not found");
        assert!(inv.is_none());
        assert!(matches!(
            decide_put(
                Some(&row),
                None,
                &"i".repeat(401),
                &patch("{\"isActive\":true}")
            )
            .0,
            KeysDecision::Fallback
        ));
    }

    #[test]
    fn decide_put_kombinasi_fields_urutan_rute_nilai_baru() {
        let row = KeyRow::from_pairs(canonical_row());
        // Urutan body acak: fields audit + kolom patch
        // urutan rute; access trim/dedupe, grup trim,
        // aturan trim/dedup/floor + budget dibuang.
        let (decision, inv) = put(
            &row,
            "{\"routingRules\":{\"maxPower\":7.9,\"allowCombos\":[\" b \",\"a\",\"b\"],\
              \"quotaTokenDaily\":5},\"keyGroup\":\"  grup-b  \",\
              \"access\":{\"restricted\":true,\"allow\":[\" GPT-5 \",\"gpt-5\",\"\",\"Claude\"]},\
              \"isActive\":false}",
            None,
        );
        let KeysDecision::UpdatePatch { set, body, .. } = decision else {
            panic!("harus UpdatePatch");
        };
        assert_eq!(
            set,
            vec![
                ("isActive", SqlScalar::Integer(0)),
                ("accessRestricted", SqlScalar::Integer(1)),
                (
                    "accessAllow",
                    SqlScalar::Text("[\"GPT-5\",\"Claude\"]".into())
                ),
                ("keyGroup", SqlScalar::Text("grup-b".into())),
                (
                    "routingRules",
                    SqlScalar::Text("{\"allowCombos\":[\"b\",\"a\"],\"maxPower\":7}".into()),
                ),
            ]
        );
        assert_eq!(
            body["key"]["access"],
            json!({"restricted": true, "allow": ["GPT-5", "Claude"]})
        );
        assert_eq!(body["key"]["keyGroup"], json!("grup-b"));
        assert_eq!(
            body["key"]["routingRules"],
            json!({"allowCombos": ["b", "a"], "maxPower": 7})
        );
        assert_eq!(body["key"]["quotaTokenDaily"], json!(1000));
        assert_eq!(
            inv.expect("audit").payload("evt-4")["fields"],
            json!(["isActive", "access", "keyGroup", "routingRules"])
        );
        // Unrestricted: allow dikirim dibuang persis JS.
        let (decision, _) = put(
            &row,
            "{\"access\":{\"restricted\":false,\"allow\":[\"gpt-5\"]}}",
            None,
        );
        let KeysDecision::UpdatePatch { set, body, .. } = decision else {
            panic!("harus UpdatePatch");
        };
        assert_eq!(
            set,
            vec![
                ("accessRestricted", SqlScalar::Integer(0)),
                ("accessAllow", SqlScalar::Text("[]".into())),
            ]
        );
        assert_eq!(
            body["key"]["access"],
            json!({"restricted": false, "allow": []})
        );
        // Aturan null/{} = hapus; allowCombos [] dipertahankan.
        for (body_text, stored) in [
            ("{\"routingRules\":null}", SqlScalar::Null),
            ("{\"routingRules\":{}}", SqlScalar::Null),
            (
                "{\"routingRules\":{\"allowCombos\":[]}}",
                SqlScalar::Text("{\"allowCombos\":[]}".into()),
            ),
        ] {
            let (decision, _) = put(&row, body_text, None);
            let KeysDecision::UpdatePatch { set, .. } = decision else {
                panic!("harus UpdatePatch: {body_text}");
            };
            assert_eq!(set, vec![("routingRules", stored)], "{body_text}");
        }
        // Grup null + templat ""/null = lepas.
        let (decision, inv) = put(&row, "{\"keyTemplate\":\"\",\"keyGroup\":null}", None);
        let KeysDecision::UpdatePatch { set, body, .. } = decision else {
            panic!("harus UpdatePatch");
        };
        assert_eq!(
            set,
            vec![
                ("keyGroup", SqlScalar::Null),
                ("keyTemplate", SqlScalar::Null),
            ]
        );
        assert_eq!(body["key"]["keyTemplate"], Value::Null);
        assert_eq!(
            inv.expect("audit").payload("evt-5")["fields"],
            json!(["keyGroup", "keyTemplate"])
        );
    }

    #[test]
    fn decide_put_validasi_error_dan_urutan() {
        let row = KeyRow::from_pairs(canonical_row());
        for (body_text, status, msg) in [
            (
                "{\"access\":null}",
                400,
                "access must be an object { restricted, allow }",
            ),
            (
                "{\"access\":[]}",
                400,
                "access must be an object { restricted, allow }",
            ),
            // Kunci ekstra urutan Object.keys JS.
            (
                "{\"access\":{\"restricted\":true,\"zeta\":1,\"2\":1,\"alpha\":1}}",
                400,
                "access: unexpected field(s) 2, zeta, alpha",
            ),
            (
                "{\"access\":{}}",
                400,
                "access.restricted must be a boolean",
            ),
            (
                "{\"access\":{\"restricted\":1}}",
                400,
                "access.restricted must be a boolean",
            ),
            (
                "{\"access\":{\"restricted\":true,\"allow\":\"gpt-5\"}}",
                400,
                "access.allow must be an array of strings",
            ),
            (
                "{\"access\":{\"restricted\":true,\"allow\":[7]}}",
                400,
                "access.allow must be an array of strings",
            ),
            (
                "{\"keyGroup\":\"\"}",
                400,
                "keyGroup harus berupa string atau null",
            ),
            (
                "{\"keyGroup\":\"  \"}",
                400,
                "keyGroup harus berupa string atau null",
            ),
            (
                "{\"keyGroup\":7}",
                400,
                "keyGroup harus berupa string atau null",
            ),
            (
                "{\"keyTemplate\":7}",
                400,
                "keyTemplate harus berupa string atau null",
            ),
            (
                "{\"routingRules\":\"x\"}",
                400,
                "aturan routing harus berupa objek",
            ),
            (
                "{\"routingRules\":{\"maxPower\":10.9}}",
                400,
                "maxPower harus 1-10",
            ),
        ] {
            let (decision, inv) = put(&row, body_text, Some(true));
            expect_respond(&decision, status, msg);
            assert!(inv.is_none(), "{body_text}");
        }
        // Batas access 200/256.
        let many = format!(
            "{{\"access\":{{\"restricted\":true,\"allow\":[{}]}}}}",
            vec!["\"a\""; 201].join(",")
        );
        expect_respond(
            &put(&row, &many, None).0,
            400,
            "access.allow has more than 200 entries",
        );
        let long = format!(
            "{{\"access\":{{\"restricted\":true,\"allow\":[\"{}\"]}}}}",
            "a".repeat(257)
        );
        expect_respond(
            &put(&row, &long, None).0,
            400,
            "access.allow entries must be at most 256 characters",
        );
        // Templat tidak ada 404 (termasuk whitespace,
        // tanpa trim) mendahului routingRules invalid;
        // access 400 mendahului templat 404.
        expect_respond(
            &put(
                &row,
                "{\"keyTemplate\":\"beta\",\"routingRules\":{\"maxPower\":99}}",
                Some(false),
            )
            .0,
            404,
            "templat \"beta\" tidak ada",
        );
        expect_respond(
            &put(&row, "{\"keyTemplate\":\" \"}", Some(false)).0,
            404,
            "templat \" \" tidak ada",
        );
        expect_respond(
            &put(
                &row,
                "{\"access\":{\"restricted\":\"x\"},\"keyTemplate\":\"beta\"}",
                Some(false),
            )
            .0,
            400,
            "access.restricted must be a boolean",
        );
        // Templat ada sukses; keberadaan tidak pasti =
        // fallback; bentuk tak dicerminkan = fallback.
        assert!(matches!(
            put(&row, "{\"keyTemplate\":\"alpha\"}", Some(true)).0,
            KeysDecision::UpdatePatch { .. }
        ));
        for (body_text, tpl) in [
            ("{\"keyTemplate\":\"alpha\"}", None),
            (
                "{\"access\":{\"restricted\":true,\"allow\":[\"modél\"]}}",
                None,
            ),
            (
                "{\"access\":{\"restricted\":true,\"allow\":[\"a\\u0008b\"]}}",
                None,
            ),
            ("{\"routingRules\":{\"maxPower\":\"5\"}}", None),
            ("{\"routingRules\":{\"allowCombos\":[\"a\\u0008b\"]}}", None),
        ] {
            assert!(
                matches!(put(&row, body_text, tpl).0, KeysDecision::Fallback),
                "harus fallback: {body_text}"
            );
        }
    }

    #[test]
    fn decide_put_non_kanonis_di_luar_patch_fallback() {
        use SqlScalar::{Blob, Integer, Null, Real, Text};
        for (name, value) in [
            ("name", Blob),
            ("machineId", Integer(7)),
            ("createdAt", Real(1.5)),
            // Access belum ter-normalize / flag aneh.
            ("accessAllow", Text("[\" GPT-5 \",\"gpt-5\"]".into())),
            ("accessAllow", Text("[\"gpt-5\", \"claude\"]".into())),
            ("accessAllow", Text("bukan-json".into())),
            ("accessRestricted", Null),
            ("accessRestricted", Integer(2)),
            ("accessRestricted", Integer(0)), // allow bukan "[]"
            ("rpmLimit", Text("60x".into())),
            ("rpmLimit", Real(1.5)),
            ("keyGroup", Text(String::new())),
            ("keyTemplate", Integer(3)),
            // routingRules: rusak, falsy, angka non-kanonis,
            // urutan kunci bukan urutan JS.
            ("routingRules", Text("rusak".into())),
            ("routingRules", Text("null".into())),
            ("routingRules", Text("{\"x\":1e2}".into())),
            ("routingRules", Text("{\"x\":1.0}".into())),
            ("routingRules", Text("{\"x\":9007199254740993}".into())),
            ("routingRules", Text("{\"b\":1,\"2\":2}".into())),
            ("routingRules", Text("{\"x\":\"a\\u0008b\"}".into())),
            // Kuota TEXT / integer raksasa (presisi JS hilang).
            ("quotaTokenDaily", Text("1000x".into())),
            ("quotaTokenDaily", Integer(9_007_199_254_740_992)),
            // Prefix kosong = derivasi membaca secret legacy.
            ("keyPrefix", Null),
            ("keyPrefix", Text(String::new())),
            ("mustRotate", Text("1x".into())),
        ] {
            let row = row_with(name, value);
            assert!(
                matches!(
                    put(&row, "{\"isActive\":true}", None).0,
                    KeysDecision::Fallback
                ),
                "harus fallback: {name}"
            );
        }
        // Junk di kolom yang ditimpa patch: sukses persis JS.
        for (name, value, body_text) in [
            (
                "accessAllow",
                Text("bukan-json".into()),
                "{\"access\":{\"restricted\":false}}",
            ),
            (
                "routingRules",
                Text("rusak".into()),
                "{\"routingRules\":null}",
            ),
            ("keyGroup", Text(String::new()), "{\"keyGroup\":\"baru\"}"),
            ("keyTemplate", Integer(3), "{\"keyTemplate\":null}"),
            ("isActive", Integer(2), "{\"isActive\":true}"),
            ("isActive", Blob, "{\"isActive\":true}"),
        ] {
            let row = row_with(name, value);
            assert!(
                matches!(
                    put(&row, body_text, None).0,
                    KeysDecision::UpdatePatch { .. }
                ),
                "harus lolos ditimpa: {name}"
            );
        }
        // isActive junk tanpa isActive di patch: fallback
        // (JS menulis ulang jadi 0).
        let row = row_with("isActive", Integer(2));
        assert!(matches!(
            put(&row, "{\"keyGroup\":\"baru\"}", None).0,
            KeysDecision::Fallback
        ));
        // Varian kanonis lain tetap lolos.
        for (name, value) in [
            ("name", Null),
            ("routingRules", Null),
            ("routingRules", Text("{}".into())),
            ("quotaTokenDaily", Integer(9_007_199_254_740_991)),
            ("mustRotate", Null),
        ] {
            let row = row_with(name, value);
            assert!(
                matches!(
                    put(&row, "{\"isActive\":true}", None).0,
                    KeysDecision::UpdatePatch { .. }
                ),
                "harus lolos: {name}"
            );
        }
    }

    #[test]
    fn decide_delete_ada_tidak_ada_payload() {
        let row = KeyRow::from_pairs(canonical_row());
        let (decision, inv) = decide_delete(Some(&row), "k1");
        assert!(
            matches!(&decision, KeysDecision::DeleteKey { status: 200, body, .. }
            if body == &json!({"message": "Key deleted successfully"}))
        );
        assert_eq!(
            inv.expect("audit").payload("evt-3"),
            json!({"v": 1, "eventId": "evt-3", "type": "api_key.deleted",
                   "id": "k1"})
        );
        let (decision, inv) = decide_delete(None, "tidak-ada");
        assert!(
            matches!(&decision, KeysDecision::DeleteMissing { status: 404, body }
            if body == &json!({"error": "Key not found"}))
        );
        assert!(inv.is_none());
        assert!(matches!(
            decide_delete(Some(&row), &"i".repeat(401)).0,
            KeysDecision::Fallback
        ));
    }
}
