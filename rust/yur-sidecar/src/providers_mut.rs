//! Batch mutasi API Rust #6
//! (docs/rust-providers-mutation-spec.md): fungsi murni
//! keputusan POST /api/providers create apikey subset
//! aman, cermin route + connectionsRepo.
//! createProviderConnection + connCrypto JS. Batch API
//! #12 (docs/rust-providers-put-delete-spec.md): PUT
//! {isActive} baris kanonis + DELETE reorder sibling.
//! I/O (body, auth, transaksi, enkripsi, fallback,
//! notify) di main.rs dan
//! yur_db::providers_writer/conn_crypto. apiKey
//! plaintext tidak pernah masuk respons, payload
//! invalidasi, atau Debug/log; di DB hanya envelope.

use serde_json::{json, Map, Value};
use yur_db::conn_crypto::{
    base64_encode, decrypt_connection_data, is_secret_field, node_base64_decode, ConnState,
    DecryptOutcome, MasterSecretSource,
};
use yur_db::providers_writer::{ConnectionRow, Existing, ProvidersDecision, SiblingRow};
use yur_db::SqlScalar;

/// Provider yang sengaja di luar subset walau kategori
/// apikey di katalog: ollama-local (apiKey opsional +
/// baseUrl PSD), bedrock/bedrock-xai (apiKeyOptionalWith
/// profile + credentialForm aws, satu-satunya di
/// registry hidup). Ketiganya fallback Node utuh.
const EXCLUDED_PROVIDERS: &[&str] = &["ollama-local", "bedrock", "bedrock-xai"];

pub struct Fields {
    /// Id provider subset sah; None = absen/null/"" (400
    /// Invalid provider deterministik).
    pub provider: Option<String>,
    /// Nama display katalog (cermin AI_PROVIDERS[provider]
    /// .name); Some persis bila provider Some.
    pub display_name: Option<String>,
    /// Secret verbatim; None = absen/null/"" (400 sesudah
    /// provider sah).
    pub api_key: Option<String>,
    /// Nama verbatim; None = pakai display_name.
    pub name: Option<String>,
    pub priority: i64,
    pub test_status: String,
}

impl std::fmt::Debug for Fields {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        // apiKey tidak pernah dicetak.
        f.debug_struct("Fields")
            .field("provider", &self.provider)
            .field("display_name", &self.display_name)
            .field("api_key", &self.api_key.as_ref().map(|_| "<redacted>"))
            .field("name", &self.name)
            .field("priority", &self.priority)
            .field("test_status", &self.test_status)
            .finish()
    }
}

pub enum BodyShape {
    Fallback,
    Malformed,
    Fields(Fields),
}

/// Provider subset sah dari katalog ter-embed: kategori
/// apikey/freeTier atau authModes memuat "apikey"
/// (cermin isValidProvider route untuk jalur apikey),
/// di luar EXCLUDED_PROVIDERS, dengan display name tak
/// kosong. Mengembalikan display name.
fn subset_display_name(provider: &str) -> Option<String> {
    if EXCLUDED_PROVIDERS.contains(&provider) {
        return None;
    }
    let entry = crate::catalog::raw_provider(provider)?;
    let category = entry.get("category").and_then(|v| v.as_str());
    // WebCookie selalu authType cookie di JS, walau suatu
    // hari registry memberinya authModes apikey.
    if category == Some("webCookie") {
        return None;
    }
    let auth_modes_apikey = entry
        .get("authModes")
        .and_then(|v| v.as_array())
        .is_some_and(|modes| modes.iter().any(|m| m.as_str() == Some("apikey")));
    if !matches!(category, Some("apikey" | "freeTier")) && !auth_modes_apikey {
        return None;
    }
    entry
        .get("display")
        .and_then(|d| d.get("name"))
        .and_then(|n| n.as_str())
        .filter(|n| !n.is_empty())
        .map(str::to_string)
}

/// Klasifikasi body POST /api/providers subset aman:
/// objek polos kunci subset persis. Kunci asing apa pun
/// (displayName/globalPriority/defaultModel/id/
/// allowOverwrite/connectionProxy*/dll), PSD tak kosong,
/// proxyPoolId terisi, provider bukan id subset persis
/// (slug/nama/kompatibel/webCookie/oauth/ollama-local/
/// bedrock/tak dikenal), atau tipe salah = fallback Node
/// (normalisasi + kontrak longgar JS tidak ditiru).
/// JSON rusak = Malformed (500 generik route).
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
    const KEYS: &[&str] = &[
        "provider",
        "apiKey",
        "name",
        "priority",
        "testStatus",
        "proxyPoolId",
        "providerSpecificData",
    ];
    if obj.keys().any(|k| !KEYS.contains(&k.as_str())) {
        return BodyShape::Fallback;
    }
    // proxyPoolId hanya bentuk null JS; terisi = lookup
    // pool + PSD milik Node.
    match obj.get("proxyPoolId") {
        None | Some(Value::Null) => {}
        Some(Value::String(s)) if s.is_empty() || s == "__none__" => {}
        Some(_) => return BodyShape::Fallback,
    }
    // providerSpecificData hanya kosong; tak kosong =
    // normalize + secret bersarang milik Node.
    match obj.get("providerSpecificData") {
        None | Some(Value::Null) => {}
        Some(Value::Object(map)) if map.is_empty() => {}
        Some(_) => return BodyShape::Fallback,
    }
    let (provider, display_name) = match obj.get("provider") {
        None | Some(Value::Null) => (None, None),
        Some(Value::String(s)) if s.is_empty() => (None, None),
        Some(Value::String(s)) => match subset_display_name(s) {
            Some(display) => (Some(s.clone()), Some(display)),
            None => return BodyShape::Fallback,
        },
        Some(_) => return BodyShape::Fallback,
    };
    let api_key = match obj.get("apiKey") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) if s.is_empty() => None,
        Some(Value::String(s)) => Some(s.clone()),
        Some(_) => return BodyShape::Fallback,
    };
    let name = match obj.get("name") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) if s.is_empty() => None,
        Some(Value::String(s)) => Some(s.clone()),
        Some(_) => return BodyShape::Fallback,
    };
    // priority || 1 JS: falsy (absen/null/false/0/"") = 1,
    // integer lain verbatim, sisanya fallback.
    let priority = match obj.get("priority") {
        None | Some(Value::Null) | Some(Value::Bool(false)) => 1,
        Some(Value::String(s)) if s.is_empty() => 1,
        Some(Value::Number(n)) => match n.as_i64() {
            Some(0) => 1,
            Some(v) if v.abs() <= 1_000_000_000 => v,
            _ => return BodyShape::Fallback,
        },
        Some(_) => return BodyShape::Fallback,
    };
    // testStatus || "unknown" JS, pola falsy yang sama.
    let test_status = match obj.get("testStatus") {
        None | Some(Value::Null) | Some(Value::Bool(false)) => "unknown".to_string(),
        Some(Value::String(s)) if s.is_empty() => "unknown".to_string(),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) if n.as_i64() == Some(0) => "unknown".to_string(),
        Some(_) => return BodyShape::Fallback,
    };
    BodyShape::Fields(Fields {
        provider,
        display_name,
        api_key,
        name,
        priority,
        test_status,
    })
}

/// Audit Node sesudah COMMIT mutasi koneksi
/// (connectionsRepo recordAuditEvent). Tanpa
/// apiKey/envelope/nama; deleted juga tanpa provider.
/// PUT isActive tanpa audit di JS = tanpa varian.
#[derive(Debug, Clone, PartialEq)]
pub enum Invalidation {
    Saved { id: String, provider: String },
    Deleted { id: String },
}

impl Invalidation {
    /// Payload v1 endpoint internal Node, kunci persis
    /// per type (validator Node ketat).
    pub fn payload(&self, event_id: &str) -> Value {
        match self {
            Invalidation::Saved { id, provider } => json!({
                "v": 1,
                "eventId": event_id,
                "type": "connection.saved",
                "id": id,
                "provider": provider,
                "authType": "apikey",
            }),
            Invalidation::Deleted { id } => json!({
                "v": 1,
                "eventId": event_id,
                "type": "connection.deleted",
                "id": id,
            }),
        }
    }
}

/// POST /api/providers subset aman. Urutan JS: provider
/// (400) -> apiKey (400) -> konflik nama (409, sebelum
/// master secret disentuh) -> enkripsi (envelope None =
/// master/entropi gagal = fallback) -> insert.
/// `envelope` dibuat pemanggil hanya bila provider +
/// apiKey sah dan tidak konflik. `new_id`/`now` pemanggil.
pub fn decide_post(
    fields: &Fields,
    existing: Existing,
    envelope: Option<Value>,
    new_id: &str,
    now: &str,
) -> (ProvidersDecision, Option<Invalidation>) {
    let Some(provider) = &fields.provider else {
        return (
            ProvidersDecision::Respond(400, json!({ "error": "Invalid provider" })),
            None,
        );
    };
    if fields.api_key.is_none() {
        return (
            ProvidersDecision::Respond(400, json!({ "error": "API Key is required" })),
            None,
        );
    }
    let name = fields
        .name
        .clone()
        .or_else(|| fields.display_name.clone())
        .unwrap_or_default();
    match existing {
        Existing::Conflict { id } => {
            // Urutan kunci + pesan persis route/repo JS.
            let mut body = Map::new();
            body.insert(
                "error".into(),
                json!(format!(
                    "A connection named \"{name}\" already exists for provider \
                     \"{provider}\". Pass allowOverwrite: true to replace it."
                )),
            );
            body.insert("code".into(), json!("PROVIDER_NAME_CONFLICT"));
            body.insert("existingId".into(), json!(id));
            body.insert("existingName".into(), json!(name));
            return (ProvidersDecision::Respond(409, Value::Object(body)), None);
        }
        Existing::Unmirrorable => return (ProvidersDecision::Fallback, None),
        Existing::None => {}
    }
    let Some(envelope) = envelope else {
        return (ProvidersDecision::Fallback, None);
    };
    // Kolom data persis connToRow+encryptConnectionData
    // JS: apiKey terhapus ke envelope, connectionProxyUrl
    // kosong ikut terhapus deleteSecrets.
    let mut psd_db = Map::new();
    psd_db.insert("connectionProxyEnabled".into(), json!(false));
    psd_db.insert("connectionNoProxy".into(), json!(""));
    let mut data = Map::new();
    data.insert("testStatus".into(), json!(fields.test_status));
    data.insert("providerSpecificData".into(), Value::Object(psd_db));
    data.insert("_yurEnc".into(), envelope);
    // Respons persis toProviderConnectionResponse: tanpa
    // apiKey, PSD respons utuh termasuk connectionProxyUrl.
    let mut psd_resp = Map::new();
    psd_resp.insert("connectionProxyEnabled".into(), json!(false));
    psd_resp.insert("connectionProxyUrl".into(), json!(""));
    psd_resp.insert("connectionNoProxy".into(), json!(""));
    let mut conn = Map::new();
    conn.insert("id".into(), json!(new_id));
    conn.insert("provider".into(), json!(provider));
    conn.insert("authType".into(), json!("apikey"));
    conn.insert("name".into(), json!(name));
    conn.insert("priority".into(), json!(fields.priority));
    conn.insert("isActive".into(), json!(true));
    conn.insert("createdAt".into(), json!(now));
    conn.insert("updatedAt".into(), json!(now));
    conn.insert("testStatus".into(), json!(fields.test_status));
    conn.insert("providerSpecificData".into(), Value::Object(psd_resp));
    let mut body = Map::new();
    body.insert("connection".into(), Value::Object(conn));
    (
        ProvidersDecision::InsertConnection {
            id: new_id.to_string(),
            provider: provider.clone(),
            name,
            priority: fields.priority,
            data_json: Value::Object(data).to_string(),
            created_at: now.to_string(),
            updated_at: now.to_string(),
            status: 201,
            body: Value::Object(body),
        },
        Some(Invalidation::Saved {
            id: new_id.to_string(),
            provider: provider.clone(),
        }),
    )
}

// ===== Batch API #12: PUT {isActive} + DELETE /api/providers/:id =====

pub use crate::keys_mut::PutShape;

/// Klasifikasi body PUT /api/providers/:id subset aman:
/// persis bentuk toggle keys batch #11 (objek polos
/// {isActive: boolean} saja). Kunci asing apa pun
/// (priority/name/apiKey/PSD/proxyPoolId/dll) = fallback
/// Node. JSON rusak = Malformed (500 generik route,
/// mendahului cek id persis JS).
pub fn put_body_shape(bytes: &[u8]) -> PutShape {
    crate::keys_mut::put_body_shape(bytes)
}

const MAX_SAFE_INT: i64 = 9_007_199_254_740_991;
/// Field secret yang di-strip toProviderConnectionResponse.
const STRIP_FIELDS: &[&str] = &["apiKey", "accessToken", "refreshToken", "idToken"];
/// Kunci kolom/encryption yang tidak boleh ada di extra
/// data: connToRow JS membuangnya dari data saat PUT.
const COLUMN_KEYS: &[&str] = &[
    "id",
    "provider",
    "authType",
    "name",
    "email",
    "priority",
    "isActive",
    "createdAt",
    "updatedAt",
    "encryptionState",
    "encryptionError",
];

fn text_or_null(v: &SqlScalar) -> Option<Value> {
    match v {
        SqlScalar::Null => Some(Value::Null),
        SqlScalar::Text(s) => Some(json!(s)),
        _ => None,
    }
}

/// Angka/string kanonis pola keys_mut: integer aman saja,
/// tanpa karakter kontrol (escape JSON.stringify vs
/// serde bisa beda).
fn canonical_scalars(v: &Value) -> bool {
    match v {
        Value::Number(n) => n
            .as_i64()
            .is_some_and(|i| i.unsigned_abs() <= MAX_SAFE_INT as u64),
        Value::String(s) => !s.chars().any(|c| (c as u32) < 0x20),
        Value::Array(items) => items.iter().all(canonical_scalars),
        Value::Object(map) => map
            .iter()
            .all(|(k, val)| !k.chars().any(|c| (c as u32) < 0x20) && canonical_scalars(val)),
        _ => true,
    }
}

/// Kunci berbahaya/non-ASCII di mana pun: prototype
/// pollution + folding regex secret JS /i tidak ditiru.
fn dangerous_keys(v: &Value) -> bool {
    match v {
        Value::Object(map) => map.iter().any(|(k, val)| {
            !k.is_ascii()
                || ["__proto__", "constructor", "prototype"].contains(&k.as_str())
                || dangerous_keys(val)
        }),
        Value::Array(items) => items.iter().any(dangerous_keys),
        _ => false,
    }
}

/// Kolom data kanonis: objek JSON yang JSON.stringify
/// JS-nya (urutan kunci integer-like termasuk) identik
/// byte-per-byte dengan isi kolom. Selain itu penulisan
/// ulang JS mengubah data = fallback Node.
fn canonical_data(text: &str) -> Option<Value> {
    if crate::combos_mut::json_depth_bytes(text.as_bytes()) > 100 {
        return None;
    }
    let parsed: Value = serde_json::from_str(text).ok()?;
    if !parsed.is_object() || !canonical_scalars(&parsed) || dangerous_keys(&parsed) {
        return None;
    }
    if serde_json::to_string(&crate::api::js_ordered(&parsed)).ok()? != text {
        return None;
    }
    Some(parsed)
}

/// Envelope kanonis persis keluaran encryptSecretsMap
/// JS: kunci [v,salt,iv,tag,data], v=1, base64 standar
/// berpadding, panjang salt/iv/tag persis.
fn canonical_envelope(env: &Value) -> bool {
    let Some(map) = env.as_object() else {
        return false;
    };
    let keys: Vec<&str> = map.keys().map(String::as_str).collect();
    if keys != ["v", "salt", "iv", "tag", "data"] || map["v"].as_i64() != Some(1) {
        return false;
    }
    for (field, want_len) in [("salt", 16), ("iv", 12), ("tag", 16), ("data", 0)] {
        let Some(s) = map[field].as_str() else {
            return false;
        };
        let decoded = node_base64_decode(s);
        if base64_encode(&decoded) != s || (want_len > 0 && decoded.len() != want_len) {
            return false;
        }
        if field == "data" && decoded.is_empty() {
            return false;
        }
    }
    true
}

/// Pindai secret string di extra terdekripsi. Hanya
/// empat field strip respons level atas yang boleh
/// membawa secret string non-kosong; secret string di
/// tempat lain (termasuk kosong, bersarang, PSD) =
/// None (JS mengumpulkan/memindahkan/membocorkannya
/// dengan cara yang tidak ditiru). Mengembalikan jumlah
/// secret strip non-kosong. Field rahasia non-string
/// dipertahankan JS apa adanya.
fn scan_secrets(node: &Value, top: bool) -> Option<usize> {
    match node {
        Value::Object(map) => {
            let mut count = 0;
            for (k, v) in map {
                if is_secret_field(k) {
                    if let Value::String(s) = v {
                        if top && STRIP_FIELDS.contains(&k.as_str()) && !s.is_empty() {
                            count += 1;
                            continue;
                        }
                        return None;
                    }
                }
                if v.is_object() || v.is_array() {
                    count += scan_secrets(v, false)?;
                }
            }
            Some(count)
        }
        Value::Array(items) => {
            let mut count = 0;
            for item in items {
                count += scan_secrets(item, false)?;
            }
            Some(count)
        }
        _ => Some(0),
    }
}

/// Respons {connection: toProviderConnectionResponse}
/// PUT untuk baris kanonis: UPDATE isActive+updatedAt
/// Rust = keadaan akhir teramati upsert penuh JS (data
/// setara semantik, envelope lama utuh byte-per-byte).
/// None = non-kanonis = fallback Node. Secret hasil
/// dekripsi hanya hidup di memori fungsi ini dan
/// di-strip dari respons.
fn canonical_put_response(
    row: &ConnectionRow,
    id: &str,
    active: bool,
    now: &str,
    source: &MasterSecretSource,
) -> Option<Value> {
    if row.get("id") != &SqlScalar::Text(id.to_string()) {
        return None;
    }
    let priority = match row.get("priority") {
        SqlScalar::Null => Value::Null,
        SqlScalar::Integer(n) if n.unsigned_abs() <= MAX_SAFE_INT as u64 => json!(n),
        _ => return None,
    };
    let SqlScalar::Text(data_text) = row.get("data") else {
        return None;
    };
    let parsed = canonical_data(data_text)?;
    let parsed_obj = parsed.as_object()?;
    if COLUMN_KEYS.iter().any(|k| parsed_obj.contains_key(*k)) {
        return None;
    }
    let envelope = parsed_obj.get("_yurEnc");
    if let Some(env) = envelope {
        if !canonical_envelope(env) {
            return None;
        }
    }
    let (extra, state) = match decrypt_connection_data(&parsed, id, source) {
        DecryptOutcome::Done { data, state, .. } => (data, state),
        DecryptOutcome::Fallback => return None,
    };
    // plaintext = JS memigrasi ke envelope; error = JS
    // membuang envelope rusak. Keduanya milik Node.
    match (envelope.is_some(), state) {
        (true, ConnState::Encrypted) | (false, ConnState::None) => {}
        _ => return None,
    }
    let extra_obj = extra.as_object()?;
    if COLUMN_KEYS.iter().any(|k| extra_obj.contains_key(*k)) {
        return None;
    }
    // PSD absen atau objek polos tanpa kunci yang
    // di-strip bersyarat JS (sessionToken bocor di
    // respons JS non-aws: tidak ditiru, fallback).
    match extra_obj.get("providerSpecificData") {
        None => {}
        Some(Value::Object(psd)) => {
            if psd.contains_key("sessionToken") || psd.contains_key("opendesignControlKey") {
                return None;
            }
        }
        Some(_) => return None,
    }
    let secrets = scan_secrets(&extra, true)?;
    // Envelope tanpa secret terkumpul dibuang JS saat
    // PUT; state none tanpa secret memang tidak punya
    // envelope untuk dibuang.
    if state == ConnState::Encrypted && secrets == 0 {
        return None;
    }
    // rowToConn: extra dulu, blok kolom menimpa;
    // merged isActive/updatedAt baru; strip empat field.
    let mut conn = Map::new();
    for (k, v) in extra_obj {
        conn.insert(k.clone(), v.clone());
    }
    conn.insert("id".into(), json!(id));
    conn.insert("provider".into(), text_or_null(row.get("provider"))?);
    conn.insert("authType".into(), text_or_null(row.get("authType"))?);
    conn.insert("name".into(), text_or_null(row.get("name"))?);
    conn.insert("email".into(), text_or_null(row.get("email"))?);
    conn.insert("priority".into(), priority);
    conn.insert("isActive".into(), json!(active));
    conn.insert("createdAt".into(), text_or_null(row.get("createdAt"))?);
    conn.insert("updatedAt".into(), json!(now));
    conn.insert("encryptionState".into(), json!(state.as_str()));
    let mut safe = Map::new();
    for (k, v) in &conn {
        if !STRIP_FIELDS.contains(&k.as_str()) {
            safe.insert(k.clone(), v.clone());
        }
    }
    let mut body = Map::new();
    body.insert(
        "connection".into(),
        crate::api::js_ordered(&Value::Object(safe)),
    );
    Some(Value::Object(body))
}

/// PUT /api/providers/:id subset {isActive} atas baris
/// terkunci writer. Tidak ada = 404 persis JS; baris
/// non-kanonis = fallback Node. Tanpa invalidasi:
/// PUT JS tanpa audit/cache.
pub fn decide_put(
    row: Option<&ConnectionRow>,
    id: &str,
    active: bool,
    now: &str,
    source: &MasterSecretSource,
) -> (ProvidersDecision, Option<Invalidation>) {
    let Some(row) = row else {
        return (
            ProvidersDecision::Respond(404, json!({ "error": "Connection not found" })),
            None,
        );
    };
    let Some(body) = canonical_put_response(row, id, active, now, source) else {
        return (ProvidersDecision::Fallback, None);
    };
    (
        ProvidersDecision::UpdateActive {
            id: id.to_string(),
            active,
            updated_at: now.to_string(),
            status: 200,
            body,
        },
        None,
    )
}

/// Batas id payload invalidasi DELETE (validator Node);
/// lebih = fallback supaya audit tidak hilang diam-diam.
fn audit_id_ok(id: &str) -> bool {
    !id.is_empty() && id.encode_utf16().count() <= 400
}

/// updatedAt sibling kanonis: NULL/"" = epoch 0 persis
/// `new Date(updatedAt || 0)` JS, atau ISO ms Z persis
/// keluaran toISOString dengan tanggal sah. Format
/// bebas Date.parse/NaN milik Node.
fn sibling_updated_ms(v: &SqlScalar) -> Option<i64> {
    match v {
        SqlScalar::Null => Some(0),
        SqlScalar::Text(s) if s.is_empty() => Some(0),
        SqlScalar::Text(s) => {
            let b = s.as_bytes();
            // YYYY-MM-DDTHH:MM:SS.mmmZ persis 24 byte.
            if b.len() != 24
                || b[4] != b'-'
                || b[7] != b'-'
                || b[10] != b'T'
                || b[13] != b':'
                || b[16] != b':'
                || b[19] != b'.'
                || b[23] != b'Z'
                || !b
                    .iter()
                    .enumerate()
                    .all(|(i, c)| [4, 7, 10, 13, 16, 19, 23].contains(&i) || c.is_ascii_digit())
            {
                return None;
            }
            let num = |a: usize, z: usize| s[a..z].parse::<i64>().ok();
            let (y, mo, d) = (num(0, 4)?, num(5, 7)?, num(8, 10)?);
            let (hh, mi, ss) = (num(11, 13)?, num(14, 16)?, num(17, 19)?);
            let leap = y % 4 == 0 && (y % 100 != 0 || y % 400 == 0);
            let days_in_month = match mo {
                1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
                4 | 6 | 9 | 11 => 30,
                2 if leap => 29,
                2 => 28,
                _ => return None,
            };
            if d < 1 || d > days_in_month || hh > 23 || mi > 59 || ss > 59 {
                return None;
            }
            crate::api::js_date_ms(&json!(s))
        }
        _ => None,
    }
}

/// reorderInTx JS atas sibling kanonis: sort stabil
/// (priority || 0) naik, updatedAt turun; target 1..N;
/// hanya yang berubah yang di-UPDATE. None = sibling
/// non-kanonis = fallback Node.
fn reorder_changes(siblings: &[SiblingRow]) -> Option<Vec<(String, i64)>> {
    let mut keyed: Vec<(String, i64, i64)> = Vec::with_capacity(siblings.len());
    for sibling in siblings {
        let SqlScalar::Text(sibling_id) = &sibling.id else {
            return None;
        };
        if keyed.iter().any(|(seen, _, _)| seen == sibling_id) {
            return None;
        }
        let priority = match &sibling.priority {
            SqlScalar::Null => 0,
            SqlScalar::Integer(n) if n.unsigned_abs() <= MAX_SAFE_INT as u64 => *n,
            _ => return None,
        };
        let updated_ms = sibling_updated_ms(&sibling.updated_at)?;
        keyed.push((sibling_id.clone(), priority, updated_ms));
    }
    // sort_by Rust stabil, persis Array.sort V8 modern;
    // tie penuh mempertahankan urutan SELECT rowid.
    keyed.sort_by(|a, b| a.1.cmp(&b.1).then_with(|| b.2.cmp(&a.2)));
    let mut changes = Vec::new();
    for (i, (sibling_id, priority, _)) in keyed.iter().enumerate() {
        let want = i as i64 + 1;
        if *priority != want {
            changes.push((sibling_id.clone(), want));
        }
    }
    Some(changes)
}

/// DELETE /api/providers/:id atas baris+sibling
/// terkunci writer. Tidak ada = 404 persis JS tanpa
/// audit/reorder; non-kanonis = fallback Node.
pub fn decide_delete(
    row: Option<&ConnectionRow>,
    siblings: &[SiblingRow],
    id: &str,
) -> (ProvidersDecision, Option<Invalidation>) {
    if !audit_id_ok(id) {
        return (ProvidersDecision::Fallback, None);
    }
    let Some(row) = row else {
        return (
            ProvidersDecision::Respond(404, json!({ "error": "Connection not found" })),
            None,
        );
    };
    if row.get("id") != &SqlScalar::Text(id.to_string()) {
        return (ProvidersDecision::Fallback, None);
    }
    // Provider NULL: reorder JS tidak menyentuh siapa
    // pun (siblings kosong dari writer). Bukan teks/null
    // = koersi binding JS milik Node.
    match row.get("provider") {
        SqlScalar::Text(_) | SqlScalar::Null => {}
        _ => return (ProvidersDecision::Fallback, None),
    }
    let Some(reorder) = reorder_changes(siblings) else {
        return (ProvidersDecision::Fallback, None);
    };
    (
        ProvidersDecision::DeleteConnection {
            id: id.to_string(),
            reorder,
            status: 200,
            body: json!({ "message": "Connection deleted successfully" }),
        },
        Some(Invalidation::Deleted { id: id.to_string() }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fields(json_text: &str) -> Fields {
        match body_shape(json_text.as_bytes()) {
            BodyShape::Fields(f) => f,
            _ => panic!("harus Fields: {json_text}"),
        }
    }

    const NOW: &str = "2026-12-18T00:00:00.000Z";
    const UUID: &str = "123e4567-e89b-42d3-a456-426614174000";

    #[test]
    fn body_shape_subset_dashboard() {
        // Bentuk AddApiKeyModal tunggal persis.
        let f = fields(
            "{\"provider\":\"anthropic\",\"name\":\"Kunci A\",\"apiKey\":\"sk-tes\",\
             \"priority\":1,\"proxyPoolId\":null,\"testStatus\":\"unknown\"}",
        );
        assert_eq!(f.provider.as_deref(), Some("anthropic"));
        assert_eq!(f.display_name.as_deref(), Some("Anthropic"));
        assert_eq!(f.name.as_deref(), Some("Kunci A"));
        assert_eq!(f.priority, 1);
        assert_eq!(f.test_status, "unknown");
        // Debug tidak membocorkan apiKey.
        assert!(!format!("{f:?}").contains("sk-tes"));
        // freeTier + dual-auth oauth/apikey ikut subset.
        assert_eq!(
            fields("{\"provider\":\"openrouter\",\"apiKey\":\"k\"}")
                .display_name
                .as_deref(),
            Some("OpenRouter")
        );
        assert!(fields("{\"provider\":\"xai\",\"apiKey\":\"k\"}")
            .provider
            .is_some());
        // Falsy priority/testStatus + proxyPoolId __none__ + PSD {}.
        let falsy = fields(
            "{\"provider\":\"anthropic\",\"apiKey\":\"k\",\"priority\":0,\
             \"testStatus\":\"\",\"proxyPoolId\":\"__none__\",\"providerSpecificData\":{}}",
        );
        assert_eq!((falsy.priority, falsy.test_status.as_str()), (1, "unknown"));
        let neg = fields("{\"provider\":\"anthropic\",\"apiKey\":\"k\",\"priority\":-5}");
        assert_eq!(neg.priority, -5);
        // Provider/apiKey/name absen = Fields deterministik.
        let missing = fields("{}");
        assert!(missing.provider.is_none() && missing.api_key.is_none());
    }

    #[test]
    fn body_shape_fallback_di_luar_subset() {
        assert!(matches!(body_shape(b"{rusak"), BodyShape::Malformed));
        for bad in [
            // Kunci asing / jalur lain.
            "{\"provider\":\"anthropic\",\"apiKey\":\"k\",\"displayName\":\"x\"}",
            "{\"provider\":\"anthropic\",\"apiKey\":\"k\",\"defaultModel\":\"m\"}",
            "{\"provider\":\"anthropic\",\"apiKey\":\"k\",\"globalPriority\":1}",
            "{\"provider\":\"anthropic\",\"apiKey\":\"k\",\"id\":\"c1\"}",
            "{\"provider\":\"anthropic\",\"apiKey\":\"k\",\"allowOverwrite\":true}",
            "{\"provider\":\"anthropic\",\"apiKey\":\"k\",\"connectionProxyEnabled\":true}",
            "{\"provider\":\"anthropic\",\"apiKey\":\"k\",\"isActive\":false}",
            "{\"provider\":\"anthropic\",\"apiKey\":\"k\",\"extra\":1}",
            // PSD tak kosong / pool terisi.
            "{\"provider\":\"anthropic\",\"apiKey\":\"k\",\"providerSpecificData\":{\"region\":\"us\"}}",
            "{\"provider\":\"anthropic\",\"apiKey\":\"k\",\"providerSpecificData\":[]}",
            "{\"provider\":\"anthropic\",\"apiKey\":\"k\",\"proxyPoolId\":\"p1\"}",
            "{\"provider\":\"anthropic\",\"apiKey\":\"k\",\"proxyPoolId\":123}",
            // Provider bukan id subset persis.
            "{\"provider\":\"Anthropic\",\"apiKey\":\"k\"}",
            "{\"provider\":\" anthropic \",\"apiKey\":\"k\"}",
            "{\"provider\":\"openai-compatible-n1\",\"apiKey\":\"k\"}",
            "{\"provider\":\"anthropic-compatible-x\",\"apiKey\":\"k\"}",
            "{\"provider\":\"custom-embedding-x\",\"apiKey\":\"k\"}",
            "{\"provider\":\"grok-web\",\"apiKey\":\"k\"}",
            "{\"provider\":\"codex\",\"apiKey\":\"k\"}",
            "{\"provider\":\"kiro\",\"apiKey\":\"k\"}",
            "{\"provider\":\"ollama-local\",\"apiKey\":\"k\"}",
            "{\"provider\":\"bedrock\",\"apiKey\":\"k\"}",
            "{\"provider\":\"bedrock-xai\",\"apiKey\":\"k\"}",
            "{\"provider\":\"tidak-ada\",\"apiKey\":\"k\"}",
            "{\"provider\":123,\"apiKey\":\"k\"}",
            // Tipe salah.
            "{\"provider\":\"anthropic\",\"apiKey\":123}",
            "{\"provider\":\"anthropic\",\"apiKey\":\"k\",\"name\":123}",
            "{\"provider\":\"anthropic\",\"apiKey\":\"k\",\"priority\":1.5}",
            "{\"provider\":\"anthropic\",\"apiKey\":\"k\",\"priority\":\"1\"}",
            "{\"provider\":\"anthropic\",\"apiKey\":\"k\",\"priority\":true}",
            "{\"provider\":\"anthropic\",\"apiKey\":\"k\",\"testStatus\":5}",
            "[1]",
            "null",
            "{\"provider\":\"anthropic\",\"apiKey\":\"\\ud800\"}",
        ] {
            assert!(
                matches!(body_shape(bad.as_bytes()), BodyShape::Fallback),
                "harus fallback: {bad}"
            );
        }
    }

    #[test]
    fn decide_post_sukses_tanpa_secret_keluar() {
        let f = fields(
            "{\"provider\":\"anthropic\",\"name\":\"  Kunci  \",\"apiKey\":\"sk-tes\",\
             \"priority\":3,\"testStatus\":\"active\"}",
        );
        let envelope = json!({"v": 1, "salt": "s", "iv": "i", "tag": "t", "data": "d"});
        let (decision, inv) = decide_post(&f, Existing::None, Some(envelope), UUID, NOW);
        let ProvidersDecision::InsertConnection {
            name,
            priority,
            data_json,
            status,
            body,
            ..
        } = decision
        else {
            panic!("harus InsertConnection");
        };
        assert_eq!(status, 201);
        assert_eq!(name, "  Kunci  ");
        assert_eq!(priority, 3);
        // Data DB: urutan kunci + PSD tanpa connectionProxyUrl.
        assert_eq!(
            data_json,
            "{\"testStatus\":\"active\",\"providerSpecificData\":\
             {\"connectionProxyEnabled\":false,\"connectionNoProxy\":\"\"},\
             \"_yurEnc\":{\"v\":1,\"salt\":\"s\",\"iv\":\"i\",\"tag\":\"t\",\"data\":\"d\"}}"
        );
        assert_eq!(
            body.to_string(),
            format!(
                "{{\"connection\":{{\"id\":\"{UUID}\",\"provider\":\"anthropic\",\
                 \"authType\":\"apikey\",\"name\":\"  Kunci  \",\"priority\":3,\
                 \"isActive\":true,\"createdAt\":\"{NOW}\",\"updatedAt\":\"{NOW}\",\
                 \"testStatus\":\"active\",\"providerSpecificData\":\
                 {{\"connectionProxyEnabled\":false,\"connectionProxyUrl\":\"\",\
                 \"connectionNoProxy\":\"\"}}}}}}"
            )
        );
        assert!(!body.to_string().contains("sk-tes"));
        assert!(!data_json.contains("sk-tes"));
        let payload = inv.expect("audit").payload("evt-1");
        assert_eq!(
            payload,
            json!({"v": 1, "eventId": "evt-1", "type": "connection.saved",
                   "id": UUID, "provider": "anthropic", "authType": "apikey"})
        );
        assert!(!payload.to_string().contains("sk-tes"));
    }

    #[test]
    fn decide_post_urutan_400_konflik_fallback() {
        // Provider absen: 400 Invalid duluan.
        let (d, inv) = decide_post(&fields("{}"), Existing::None, None, UUID, NOW);
        assert!(matches!(&d, ProvidersDecision::Respond(400, b)
            if b == &json!({"error": "Invalid provider"})));
        assert!(inv.is_none());
        // apiKey absen sesudah provider sah: 400 API Key.
        let (d, _) = decide_post(
            &fields("{\"provider\":\"anthropic\"}"),
            Existing::None,
            None,
            UUID,
            NOW,
        );
        assert!(matches!(&d, ProvidersDecision::Respond(400, b)
            if b == &json!({"error": "API Key is required"})));
        // Konflik: 409 persis, tanpa envelope (master tak disentuh).
        let f = fields("{\"provider\":\"anthropic\",\"apiKey\":\"k\"}");
        let (d, inv) = decide_post(
            &f,
            Existing::Conflict { id: "lama".into() },
            None,
            UUID,
            NOW,
        );
        let ProvidersDecision::Respond(409, body) = d else {
            panic!("harus 409");
        };
        assert_eq!(
            body.to_string(),
            "{\"error\":\"A connection named \\\"Anthropic\\\" already exists \
             for provider \\\"anthropic\\\". Pass allowOverwrite: true to \
             replace it.\",\"code\":\"PROVIDER_NAME_CONFLICT\",\
             \"existingId\":\"lama\",\"existingName\":\"Anthropic\"}"
        );
        assert!(inv.is_none());
        // Nama absen sukses = display name.
        let (d, _) = decide_post(&f, Existing::None, Some(json!({"v": 1})), UUID, NOW);
        assert!(
            matches!(&d, ProvidersDecision::InsertConnection { name, .. }
            if name == "Anthropic")
        );
        // Envelope absen / existing tak tercerminkan: fallback.
        assert!(matches!(
            decide_post(&f, Existing::None, None, UUID, NOW).0,
            ProvidersDecision::Fallback
        ));
        assert!(matches!(
            decide_post(&f, Existing::Unmirrorable, Some(json!({"v": 1})), UUID, NOW).0,
            ProvidersDecision::Fallback
        ));
    }

    fn master() -> MasterSecretSource {
        MasterSecretSource {
            env_secret: Some("master-tes-0123456789abcdef0123456789".into()),
            data_dir: None,
        }
    }

    fn conn_row(data: String) -> ConnectionRow {
        ConnectionRow::from_pairs(vec![
            ("id", SqlScalar::Text("c1".into())),
            ("provider", SqlScalar::Text("anthropic".into())),
            ("authType", SqlScalar::Text("apikey".into())),
            ("name", SqlScalar::Text("Kunci A".into())),
            ("email", SqlScalar::Null),
            ("priority", SqlScalar::Integer(2)),
            ("isActive", SqlScalar::Integer(1)),
            ("data", SqlScalar::Text(data)),
            (
                "createdAt",
                SqlScalar::Text("2026-12-17T01:00:00.000Z".into()),
            ),
            (
                "updatedAt",
                SqlScalar::Text("2026-12-17T01:00:00.000Z".into()),
            ),
        ])
    }

    fn encrypted_data(api_key: &str) -> String {
        let envelope =
            yur_db::conn_crypto::encrypt_api_key_envelope(api_key, "c1", &master()).unwrap();
        format!(
            "{{\"testStatus\":\"unknown\",\"providerSpecificData\":\
             {{\"connectionProxyEnabled\":false,\"connectionNoProxy\":\"\"}},\
             \"_yurEnc\":{envelope}}}"
        )
    }

    #[test]
    fn put_body_shape_subset_toggle() {
        assert!(matches!(
            put_body_shape(b"{\"isActive\":false}"),
            PutShape::Active(false)
        ));
        assert!(matches!(put_body_shape(b"{rusak"), PutShape::Malformed));
        for bad in [
            "{}",
            "{\"isActive\":0}",
            "{\"isActive\":\"false\"}",
            "{\"priority\":1}",
            "{\"isActive\":true,\"name\":\"x\"}",
            "{\"apiKey\":\"k\"}",
            "{\"providerSpecificData\":{}}",
            "{\"proxyPoolId\":null}",
            "null",
            "[{\"isActive\":true}]",
        ] {
            assert!(
                matches!(put_body_shape(bad.as_bytes()), PutShape::Fallback),
                "harus fallback: {bad}"
            );
        }
    }

    #[test]
    fn decide_put_terenkripsi_kanonis_tanpa_secret_keluar() {
        let row = conn_row(encrypted_data("sk-tes-rahasia"));
        let (decision, inv) = decide_put(Some(&row), "c1", false, NOW, &master());
        assert!(inv.is_none(), "PUT JS tanpa audit");
        let ProvidersDecision::UpdateActive {
            active,
            updated_at,
            status,
            body,
            ..
        } = decision
        else {
            panic!("harus UpdateActive");
        };
        assert_eq!((active, status), (false, 200));
        assert_eq!(updated_at, NOW);
        assert_eq!(
            body.to_string(),
            format!(
                "{{\"connection\":{{\"testStatus\":\"unknown\",\
                 \"providerSpecificData\":{{\"connectionProxyEnabled\":false,\
                 \"connectionNoProxy\":\"\"}},\"id\":\"c1\",\
                 \"provider\":\"anthropic\",\"authType\":\"apikey\",\
                 \"name\":\"Kunci A\",\"email\":null,\"priority\":2,\
                 \"isActive\":false,\
                 \"createdAt\":\"2026-12-17T01:00:00.000Z\",\
                 \"updatedAt\":\"{NOW}\",\"encryptionState\":\"encrypted\"}}}}"
            )
        );
        assert!(!body.to_string().contains("sk-tes-rahasia"));
        // Baris tidak ada: 404 persis.
        let (d, inv) = decide_put(None, "c1", true, NOW, &master());
        assert!(matches!(&d, ProvidersDecision::Respond(404, b)
            if b == &json!({"error": "Connection not found"})));
        assert!(inv.is_none());
    }

    #[test]
    fn decide_put_none_sukses_nonkanonis_fallback() {
        // State none tanpa PSD/secret: sukses.
        let row = conn_row("{\"testStatus\":\"active\",\"defaultModel\":\"m1\"}".into());
        assert!(matches!(
            decide_put(Some(&row), "c1", true, NOW, &master()).0,
            ProvidersDecision::UpdateActive { .. }
        ));
        let envelope =
            yur_db::conn_crypto::encrypt_api_key_envelope("sk-x", "c1", &master()).unwrap();
        for data in [
            // Plaintext secret: JS migrasi ke envelope.
            "{\"apiKey\":\"sk-plain\"}".to_string(),
            // Secret PSD kosong di samping envelope.
            format!(
                "{{\"providerSpecificData\":{{\"connectionProxyUrl\":\"\"}},\
                 \"_yurEnc\":{envelope}}}"
            ),
            // clientSecret level atas tidak di-strip respons JS.
            format!("{{\"clientSecret\":\"s3cr3t\",\"_yurEnc\":{envelope}}}"),
            // PSD null/string/sessionToken.
            "{\"providerSpecificData\":null}".to_string(),
            "{\"providerSpecificData\":\"x\"}".to_string(),
            "{\"providerSpecificData\":{\"sessionToken\":null}}".to_string(),
            // Data bukan JSON kanonis (spasi, angka 1e2,
            // kunci kolom di extra, __proto__).
            "{ \"testStatus\": \"active\" }".to_string(),
            "{\"globalPriority\":1e2}".to_string(),
            "{\"id\":\"evil\"}".to_string(),
            "{\"__proto__\":{}}".to_string(),
            // Envelope bukan bentuk JS (kunci ekstra).
            "{\"_yurEnc\":{\"v\":1,\"salt\":\"AA==\",\"iv\":\"AA==\",\
             \"tag\":\"AA==\",\"data\":\"AA==\",\"extra\":1}}"
                .to_string(),
        ] {
            let row = conn_row(data.clone());
            assert!(
                matches!(
                    decide_put(Some(&row), "c1", true, NOW, &master()).0,
                    ProvidersDecision::Fallback
                ),
                "harus fallback: {data}"
            );
        }
        // Envelope apiKey kosong: secret tidak terkumpul,
        // JS membuang envelope.
        let row = conn_row(encrypted_data(""));
        assert!(matches!(
            decide_put(Some(&row), "c1", true, NOW, &master()).0,
            ProvidersDecision::Fallback
        ));
        // Master beda: state error, JS membuang envelope.
        let wrong = MasterSecretSource {
            env_secret: Some("master-lain-0123456789abcdef0123456789".into()),
            data_dir: None,
        };
        let row = conn_row(encrypted_data("sk-x"));
        assert!(matches!(
            decide_put(Some(&row), "c1", true, NOW, &wrong).0,
            ProvidersDecision::Fallback
        ));
        // Priority teks: koersi JS milik Node.
        let mut pairs = vec![
            ("id", SqlScalar::Text("c1".into())),
            ("provider", SqlScalar::Text("anthropic".into())),
            ("authType", SqlScalar::Text("apikey".into())),
            ("name", SqlScalar::Null),
            ("email", SqlScalar::Null),
            ("priority", SqlScalar::Text("2".into())),
            ("isActive", SqlScalar::Integer(1)),
            ("data", SqlScalar::Text("{}".into())),
            ("createdAt", SqlScalar::Null),
            ("updatedAt", SqlScalar::Null),
        ];
        let row = ConnectionRow::from_pairs(pairs.clone());
        assert!(matches!(
            decide_put(Some(&row), "c1", true, NOW, &master()).0,
            ProvidersDecision::Fallback
        ));
        pairs[5].1 = SqlScalar::Integer(9_007_199_254_740_992);
        let row = ConnectionRow::from_pairs(pairs);
        assert!(matches!(
            decide_put(Some(&row), "c1", true, NOW, &master()).0,
            ProvidersDecision::Fallback
        ));
    }

    fn sibling(id: &str, priority: SqlScalar, updated: SqlScalar) -> SiblingRow {
        SiblingRow {
            id: SqlScalar::Text(id.into()),
            priority,
            updated_at: updated,
        }
    }

    #[test]
    fn decide_delete_reorder_tie_null_epoch() {
        let row = conn_row("{}".into());
        // Urutan SELECT: b(prio 2, upd lama), a(prio 2,
        // upd baru), c(prio null, upd null), d(prio 0).
        // Sort JS: c(0,epoch) vs d(0,baru) -> d dulu;
        // a sebelum b (updatedAt turun).
        let siblings = vec![
            sibling(
                "b",
                SqlScalar::Integer(2),
                SqlScalar::Text("2026-12-17T01:00:00.000Z".into()),
            ),
            sibling(
                "a",
                SqlScalar::Integer(2),
                SqlScalar::Text("2026-12-17T02:00:00.000Z".into()),
            ),
            sibling("c", SqlScalar::Null, SqlScalar::Null),
            sibling(
                "d",
                SqlScalar::Integer(0),
                SqlScalar::Text("2026-12-17T03:00:00.000Z".into()),
            ),
        ];
        let (decision, inv) = decide_delete(Some(&row), &siblings, "c1");
        let ProvidersDecision::DeleteConnection {
            reorder,
            status,
            body,
            ..
        } = decision
        else {
            panic!("harus DeleteConnection");
        };
        assert_eq!(status, 200);
        assert_eq!(body, json!({"message": "Connection deleted successfully"}));
        assert_eq!(
            reorder,
            [
                ("d".to_string(), 1),
                ("c".to_string(), 2),
                ("a".to_string(), 3),
                ("b".to_string(), 4),
            ]
        );
        let payload = inv.expect("audit deleted").payload("evt-1");
        assert_eq!(
            payload,
            json!({"v": 1, "eventId": "evt-1",
                   "type": "connection.deleted", "id": "c1"})
        );
        // Sudah 1..N urut: tanpa UPDATE sibling.
        let siblings = vec![
            sibling(
                "a",
                SqlScalar::Integer(1),
                SqlScalar::Text("2026-12-17T01:00:00.000Z".into()),
            ),
            sibling(
                "b",
                SqlScalar::Integer(2),
                SqlScalar::Text("2026-12-17T01:00:00.000Z".into()),
            ),
        ];
        let (decision, _) = decide_delete(Some(&row), &siblings, "c1");
        assert!(matches!(
            &decision,
            ProvidersDecision::DeleteConnection { reorder, .. } if reorder.is_empty()
        ));
        // Tidak ada: 404 tanpa audit.
        let (d, inv) = decide_delete(None, &[], "c1");
        assert!(matches!(&d, ProvidersDecision::Respond(404, b)
            if b == &json!({"error": "Connection not found"})));
        assert!(inv.is_none());
    }

    #[test]
    fn decide_delete_nonkanonis_fallback() {
        let row = conn_row("{}".into());
        for siblings in [
            vec![sibling("a", SqlScalar::Text("1".into()), SqlScalar::Null)],
            vec![sibling("a", SqlScalar::Real(1.5), SqlScalar::Null)],
            vec![sibling(
                "a",
                SqlScalar::Integer(1),
                SqlScalar::Text("17 Dec 2026".into()),
            )],
            vec![sibling(
                "a",
                SqlScalar::Integer(1),
                SqlScalar::Text("2026-02-31T00:00:00.000Z".into()),
            )],
            vec![SiblingRow {
                id: SqlScalar::Blob,
                priority: SqlScalar::Integer(1),
                updated_at: SqlScalar::Null,
            }],
        ] {
            assert!(matches!(
                decide_delete(Some(&row), &siblings, "c1").0,
                ProvidersDecision::Fallback
            ));
        }
        // Id kepanjangan: audit tidak boleh hilang diam-diam.
        assert!(matches!(
            decide_delete(None, &[], &"i".repeat(401)).0,
            ProvidersDecision::Fallback
        ));
    }
}
