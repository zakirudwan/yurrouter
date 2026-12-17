//! Batch mutasi API Rust #5 (docs/rust-keys-mutation-spec.md):
//! fungsi murni keputusan POST /api/keys create name-only,
//! cermin route + apiKeysRepo.createApiKey +
//! machineId.getConsistentMachineId JS. Batch API #11
//! (docs/rust-keys-put-delete-spec.md): PUT {isActive}
//! baris kanonis dan DELETE tanpa usage, cermin route
//! [id] updateApiKey/deleteApiKey JS. I/O (body, auth,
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
    Created { id: String, name: String },
    Updated { id: String },
    Deleted { id: String },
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
            Invalidation::Updated { id } => json!({
                "v": 1,
                "eventId": event_id,
                "type": "api_key.updated",
                "id": id,
                "fields": ["isActive"],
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

pub enum PutShape {
    Fallback,
    Malformed,
    Active(bool),
}

/// Klasifikasi body PUT /api/keys/:id batch #11: objek
/// polos kunci subset {isActive} persis, boolean saja
/// (payload toggle dashboard). Kunci asing apa pun
/// (kuota/access/grup/templat/aturan/reset/rpm/tpm —
/// budget-per-key tidak disentuh) = fallback Node.
/// {} / isActive absen / bukan boolean / non-objek =
/// fallback (koersi + audit fields:[] JS tidak ditiru).
/// JSON rusak = Malformed (500 generik route, mendahului
/// cek id persis JS).
pub fn put_body_shape(bytes: &[u8]) -> PutShape {
    if crate::combos_mut::has_surrogate_escape(bytes)
        || crate::combos_mut::json_depth_bytes(bytes) > 100
    {
        return PutShape::Fallback;
    }
    let obj = match serde_json::from_slice::<Value>(bytes) {
        Err(_) => return PutShape::Malformed,
        Ok(Value::Object(map)) => map,
        Ok(_) => return PutShape::Fallback,
    };
    if obj.len() != 1 {
        return PutShape::Fallback;
    }
    match obj.get("isActive") {
        Some(Value::Bool(active)) => PutShape::Active(*active),
        _ => PutShape::Fallback,
    }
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

/// Respons {key: rowToKey} PUT untuk baris kanonis:
/// penulisan-ulang penuh updateApiKey JS identik dengan
/// isi kolom sekarang kecuali isActive, jadi UPDATE satu
/// kolom Rust = keadaan akhir JS. None = non-kanonis =
/// fallback Node. Urutan kunci persis rowToKey JS;
/// tanpa quotaUsage (hanya GET list), key selalu null,
/// secret tidak pernah dibaca.
fn canonical_key_response(row: &KeyRow, id: &str, active: bool) -> Option<Value> {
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
    let mut key = Map::new();
    key.insert("id".into(), json!(id));
    key.insert("key".into(), Value::Null);
    key.insert("name".into(), text_or_null(row.get("name"))?);
    key.insert("machineId".into(), text_or_null(row.get("machineId"))?);
    key.insert("isActive".into(), json!(active));
    key.insert("createdAt".into(), text_or_null(row.get("createdAt"))?);
    key.insert(
        "access".into(),
        canonical_access(row.get("accessRestricted"), row.get("accessAllow"))?,
    );
    key.insert("rpmLimit".into(), safe_int_or_null(row.get("rpmLimit"))?);
    key.insert("tpmLimit".into(), safe_int_or_null(row.get("tpmLimit"))?);
    key.insert("keyGroup".into(), group("keyGroup")?);
    key.insert("keyTemplate".into(), group("keyTemplate")?);
    key.insert(
        "routingRules".into(),
        canonical_routing_rules(row.get("routingRules"))?,
    );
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

/// PUT /api/keys/:id subset {isActive} atas baris
/// terkunci writer. Tidak ada = 404 persis JS; baris
/// non-kanonis / id kepanjangan = fallback Node.
pub fn decide_put(
    row: Option<&KeyRow>,
    id: &str,
    active: bool,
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
    let Some(body) = canonical_key_response(row, id, active) else {
        return (KeysDecision::Fallback, None);
    };
    (
        KeysDecision::UpdateActive {
            id: id.to_string(),
            active,
            status: 200,
            body,
        },
        Some(Invalidation::Updated { id: id.to_string() }),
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

    #[test]
    fn put_body_shape_klasifikasi() {
        assert!(matches!(
            put_body_shape(b"{\"isActive\":true}"),
            PutShape::Active(true)
        ));
        assert!(matches!(
            put_body_shape(b"{\"isActive\":false}"),
            PutShape::Active(false)
        ));
        assert!(matches!(put_body_shape(b"{rusak"), PutShape::Malformed));
        assert!(matches!(put_body_shape(b""), PutShape::Malformed));
        for bad in [
            "{}",
            "{\"isActive\":1}",
            "{\"isActive\":0}",
            "{\"isActive\":\"true\"}",
            "{\"isActive\":null}",
            "{\"isActive\":true,\"quotaTokenDaily\":100}",
            "{\"isActive\":true,\"quotaTokenDaily\":null}",
            "{\"isActive\":true,\"access\":{\"restricted\":false,\"allow\":[]}}",
            "{\"isActive\":true,\"keyGroup\":\"g\"}",
            "{\"isActive\":true,\"keyTemplate\":\"t\"}",
            "{\"isActive\":true,\"routingRules\":{}}",
            "{\"isActive\":true,\"resetQuotaUsage\":true}",
            "{\"isActive\":true,\"rpmLimit\":60}",
            "{\"isActive\":true,\"name\":\"x\"}",
            "{\"isActive\":true,\"extra\":1}",
            "null",
            "[{\"isActive\":true}]",
            "\"teks\"",
            "123",
            "{\"isActive\":true,\"x\":\"\\ud800\"}",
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
        let (decision, inv) = decide_put(Some(&row), "k1", false);
        let KeysDecision::UpdateActive {
            active,
            status,
            body,
            ..
        } = decision
        else {
            panic!("harus UpdateActive");
        };
        assert_eq!((active, status), (false, 200));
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
        // Tidak ada = 404; id kepanjangan = fallback.
        let (decision, inv) = decide_put(None, "tidak-ada", true);
        assert!(matches!(&decision, KeysDecision::Respond(404, b)
            if b == &json!({"error": "Key not found"})));
        assert!(inv.is_none());
        assert!(matches!(
            decide_put(Some(&row), &"i".repeat(401), true).0,
            KeysDecision::Fallback
        ));
    }

    #[test]
    fn decide_put_non_kanonis_fallback() {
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
                matches!(decide_put(Some(&row), "k1", true).0, KeysDecision::Fallback),
                "harus fallback: {name}"
            );
        }
        // Varian kanonis lain tetap lolos.
        for (name, value) in [
            ("accessRestricted", Integer(0)),
            ("name", Null),
            ("routingRules", Null),
            ("routingRules", Text("{}".into())),
            ("quotaTokenDaily", Integer(9_007_199_254_740_991)),
            ("mustRotate", Null),
            ("isActive", Blob), // ditimpa boolean baru
        ] {
            let mut cols = canonical_row();
            if name == "accessRestricted" {
                for col in cols.iter_mut() {
                    if col.0 == "accessAllow" {
                        col.1 = Text("[]".into());
                    }
                }
            }
            for col in cols.iter_mut() {
                if col.0 == name {
                    col.1 = value.clone();
                }
            }
            let row = KeyRow::from_pairs(cols);
            assert!(
                matches!(
                    decide_put(Some(&row), "k1", true).0,
                    KeysDecision::UpdateActive { .. }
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
