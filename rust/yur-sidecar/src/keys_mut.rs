//! Batch mutasi API Rust #5 (docs/rust-keys-mutation-spec.md):
//! fungsi murni keputusan POST /api/keys create name-only,
//! cermin route + apiKeysRepo.createApiKey +
//! machineId.getConsistentMachineId JS. I/O (body, auth,
//! transaksi, fallback, notify) di main.rs dan
//! yur_db::keys_writer. Plaintext key hanya hidup di
//! respons 201; hash hanya masuk DB; keduanya tidak
//! pernah dilog / masuk payload invalidasi.

use serde_json::{json, Map, Value};
use yur_db::keys_writer::KeysDecision;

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

/// Audit Node sesudah COMMIT create key (apiKeysRepo
/// recordAuditEvent api_key.created). Tanpa key/hash.
#[derive(Debug, Clone, PartialEq)]
pub struct Invalidation {
    pub id: String,
    pub name: String,
}

impl Invalidation {
    /// Payload v1 endpoint internal Node.
    pub fn payload(&self, event_id: &str) -> Value {
        json!({
            "v": 1,
            "eventId": event_id,
            "type": "api_key.created",
            "id": self.id,
            "name": self.name,
        })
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
        Some(Invalidation {
            id: new_id.to_string(),
            name: name.clone(),
        }),
    )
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
}
