//! Batch mutasi API Rust #6
//! (docs/rust-providers-mutation-spec.md): fungsi murni
//! keputusan POST /api/providers create apikey subset
//! aman, cermin route + connectionsRepo.
//! createProviderConnection + connCrypto JS. I/O (body,
//! auth, transaksi, enkripsi, fallback, notify) di
//! main.rs dan yur_db::providers_writer/conn_crypto.
//! apiKey plaintext tidak pernah masuk respons, payload
//! invalidasi, atau Debug/log; di DB hanya envelope.

use serde_json::{json, Map, Value};
use yur_db::providers_writer::{Existing, ProvidersDecision};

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

/// Audit Node sesudah COMMIT create koneksi
/// (connectionsRepo recordAuditEvent connection.saved).
/// Tanpa apiKey/envelope/nama.
#[derive(Debug, Clone, PartialEq)]
pub struct Invalidation {
    pub id: String,
    pub provider: String,
}

impl Invalidation {
    /// Payload v1 endpoint internal Node.
    pub fn payload(&self, event_id: &str) -> Value {
        json!({
            "v": 1,
            "eventId": event_id,
            "type": "connection.saved",
            "id": self.id,
            "provider": self.provider,
            "authType": "apikey",
        })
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
        Some(Invalidation {
            id: new_id.to_string(),
            provider: provider.clone(),
        }),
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
}
