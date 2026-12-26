//! Port envelope connCrypto (batch API #3 dekripsi,
//! docs/rust-api-batch3-spec.md; batch mutasi #6 enkripsi
//! subset apiKey, docs/rust-providers-mutation-spec.md) —
//! cermin `src/lib/yur/connCrypto.js` persis:
//! master secret (env/file, TIDAK pernah dibuat Rust) ->
//! KEK scrypt N=2^17 sekali per proses -> kunci per koneksi
//! HKDF-SHA256 -> AES-256-GCM envelope v1 {_yurEnc}.
//! Migrasi tetap milik Node. Secret tidak pernah masuk
//! log/Debug.

use aes_gcm::{AeadInPlace, Aes256Gcm, KeyInit, Nonce, Tag};
use hmac::{Hmac, Mac};
use serde_json::Value;
use sha2::Sha256;
use std::path::PathBuf;
use std::sync::Mutex;

const SALT_LEN: usize = 16;
const IV_LEN: usize = 12;
const TAG_LEN: usize = 16;
const KEY_LEN: usize = 32;

const ERR_UNKNOWN: &str = "Envelope enkripsi koneksi tidak dikenal / rusak";
const ERR_LENGTH: &str = "Envelope enkripsi koneksi rusak (panjang salt/iv/tag salah)";
const ERR_DECRYPT: &str =
    "Gagal mendekripsi kredensial koneksi (kunci master tidak cocok / data rusak)";
const ERR_NOT_JSON: &str = "Isi envelope enkripsi koneksi bukan JSON valid";
const ERR_NOT_OBJECT: &str = "Isi envelope enkripsi koneksi bukan objek";

/// Sumber master secret: env YUR_MASTER_SECRET + DATA_DIR file.
/// Nilai secret sendiri tidak disimpan di struct ini.
#[derive(Clone)]
pub struct MasterSecretSource {
    pub env_secret: Option<String>,
    pub data_dir: Option<PathBuf>,
}

impl std::fmt::Debug for MasterSecretSource {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        // Jangan pernah mencetak nilai env secret.
        f.debug_struct("MasterSecretSource")
            .field(
                "env_secret",
                &self.env_secret.as_ref().map(|_| "<redacted>"),
            )
            .field("data_dir", &self.data_dir)
            .finish()
    }
}

enum LoadError {
    /// Pesan persis yang JS lempar (jadi encryptionError).
    Message(String),
    /// Bentuk yang tidak dicerminkan -> fallback Node.
    Fallback,
}

impl MasterSecretSource {
    /// Cermin loadMasterSecret TANPA membuat file: file hilang ->
    /// JS membuat secret baru lalu dekripsi gagal ERR_DECRYPT;
    /// Rust mengembalikan pesan yang sama tanpa efek samping tulis.
    fn load(&self) -> Result<Vec<u8>, LoadError> {
        if let Some(env) = self.env_secret.as_deref().filter(|s| !s.is_empty()) {
            if env.len() < 32 {
                return Err(LoadError::Message(
                    "YUR_MASTER_SECRET minimal 32 byte".into(),
                ));
            }
            return Ok(env.as_bytes().to_vec());
        }
        let Some(dir) = &self.data_dir else {
            return Err(LoadError::Message(ERR_DECRYPT.into()));
        };
        match std::fs::read_to_string(dir.join("yur-master-secret")) {
            Ok(raw) => {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    return Err(LoadError::Message(
                        "File master secret kosong/rusak — pulihkan dari backup, \
                         tidak dibuat ulang diam-diam"
                            .into(),
                    ));
                }
                Ok(trimmed.as_bytes().to_vec())
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                Err(LoadError::Message(ERR_DECRYPT.into()))
            }
            // Izin/IO lain: JS melempar pesan OS-nya; Node yang jawab.
            Err(_) => Err(LoadError::Fallback),
        }
    }
}

/// Cache KEK per proses (JS: kekCache per dir+secret). Kunci cache
/// hash SHA-256 secret, bukan secret mentah.
static KEK_CACHE: Mutex<Option<(String, [u8; KEY_LEN])>> = Mutex::new(None);

fn connection_kek(source: &MasterSecretSource) -> Result<[u8; KEY_LEN], LoadError> {
    let mut secret = source.load()?;
    let cache_key = crate::hash_api_key(std::str::from_utf8(&secret).unwrap_or(""));
    if let Ok(cache) = KEK_CACHE.lock() {
        if let Some((k, kek)) = cache.as_ref() {
            if *k == cache_key {
                let kek = *kek;
                secret.iter_mut().for_each(|b| *b = 0);
                return Ok(kek);
            }
        }
    }
    let params = scrypt::Params::new(17, 8, 1, KEY_LEN)
        .map_err(|_| LoadError::Message(ERR_DECRYPT.into()))?;
    let mut kek = [0u8; KEY_LEN];
    let result = scrypt::scrypt(&secret, b"yurrouter-conn-kek-v1", &params, &mut kek);
    secret.iter_mut().for_each(|b| *b = 0);
    result.map_err(|_| LoadError::Message(ERR_DECRYPT.into()))?;
    if let Ok(mut cache) = KEK_CACHE.lock() {
        *cache = Some((cache_key, kek));
    }
    Ok(kek)
}

/// HKDF-SHA256 (RFC 5869) ikm=KEK, salt per koneksi,
/// info `yurrouter-conn-v1:<id>` — cermin crypto.hkdfSync JS.
fn derive_connection_key(kek: &[u8; KEY_LEN], connection_id: &str, salt: &[u8]) -> [u8; KEY_LEN] {
    let mut extract =
        <Hmac<Sha256> as Mac>::new_from_slice(salt).expect("HMAC menerima kunci apa pun");
    extract.update(kek);
    let prk = extract.finalize().into_bytes();
    let info = format!("yurrouter-conn-v1:{connection_id}");
    let mut expand =
        <Hmac<Sha256> as Mac>::new_from_slice(&prk).expect("HMAC menerima kunci apa pun");
    expand.update(info.as_bytes());
    expand.update(&[1u8]);
    let okm = expand.finalize().into_bytes();
    let mut key = [0u8; KEY_LEN];
    key.copy_from_slice(&okm[..KEY_LEN]);
    key
}

/// Dekode base64 longgar persis Buffer.from(s, "base64") Node:
/// alfabet standar + urlsafe, karakter lain diabaikan, `=`
/// menghentikan masukan, padding tidak wajib, sisa 1 char dibuang.
pub fn node_base64_decode(s: &str) -> Vec<u8> {
    let mut vals: Vec<u8> = Vec::with_capacity(s.len() * 3 / 4 + 3);
    for c in s.bytes() {
        if c == b'=' {
            break;
        }
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            _ => continue,
        };
        vals.push(v);
    }
    let mut out = Vec::with_capacity(vals.len() * 3 / 4 + 3);
    for chunk in vals.chunks(4) {
        if chunk.len() == 1 {
            break; // 6 bit sisa tidak membentuk byte (Node membuangnya)
        }
        let mut acc: u32 = 0;
        for (i, v) in chunk.iter().enumerate() {
            acc |= (*v as u32) << (18 - 6 * i);
        }
        out.push((acc >> 16) as u8);
        if chunk.len() > 2 {
            out.push((acc >> 8) as u8);
        }
        if chunk.len() > 3 {
            out.push(acc as u8);
        }
    }
    out
}

const SECRET_FIELD_NAMES: &[&str] = &[
    "apiKey",
    "accessToken",
    "refreshToken",
    "clientSecret",
    "idToken",
    "token",
    "api_key",
    "client_secret",
    "sessionToken",
    "copilotToken",
    "opendesignControlKey",
    "cloudideToken",
    "cookie",
    "password",
    "authorization",
    "connectionProxyUrl",
    "proxyUrl",
    "outboundProxyUrl",
    "webhookSecret",
    "botToken",
    "oidcClientSecret",
];

/// Cermin isSecretField: set persis + regex
/// /token|secret|password|cookie|api[-_]?key|authorization|
/// credential|privatekey|controlkey/i (ASCII; kunci non-ASCII
/// ditangani fallback di pemanggil).
pub fn is_secret_field(key: &str) -> bool {
    if SECRET_FIELD_NAMES.contains(&key) {
        return true;
    }
    let lower = key.to_ascii_lowercase();
    [
        "token",
        "secret",
        "password",
        "cookie",
        "authorization",
        "credential",
        "privatekey",
        "controlkey",
        "apikey",
        "api-key",
        "api_key",
    ]
    .iter()
    .any(|p| lower.contains(p))
}

fn count_plaintext_secrets(node: &Value) -> usize {
    match node {
        Value::Object(map) => map
            .iter()
            .map(|(k, v)| {
                if is_secret_field(k) && v.as_str().is_some_and(|s| !s.is_empty()) {
                    1
                } else {
                    count_plaintext_secrets(v)
                }
            })
            .sum(),
        Value::Array(items) => items.iter().map(count_plaintext_secrets).sum(),
        _ => 0,
    }
}

/// Cermin `getConnectionSecretsState(data)` di
/// `src/lib/yur/connCrypto.js`:
/// - non-objek / falsy -> `None`
/// - `_yurEnc` truthy dan bertipe object/array -> `Encrypted` bila
///   sisa data tanpa rahasia plaintext, selain itu `Plaintext`
/// - selain itu `Plaintext` bila ada rahasia plaintext, `None` bila tidak.
///
/// Kunci non-ASCII -> `None` (fallback Node; folding regex /i tidak
/// dicerminkan).
pub fn connection_secrets_state(data: &Value) -> Option<ConnState> {
    if has_non_ascii_key(data) {
        return None;
    }
    let truthy = match data {
        Value::Null | Value::Bool(false) => false,
        Value::Number(n) => n.as_f64() != Some(0.0),
        Value::String(s) => !s.is_empty(),
        _ => true,
    };
    if !truthy || !(data.is_object() || data.is_array()) {
        return Some(ConnState::None);
    }
    if let Some(map) = data.as_object() {
        if let Some(env) = map.get("_yurEnc") {
            if env.is_object() || env.is_array() {
                let rest: serde_json::Map<String, Value> = map
                    .iter()
                    .filter(|(k, _)| k.as_str() != "_yurEnc")
                    .map(|(k, v)| (k.clone(), v.clone()))
                    .collect();
                return Some(if count_plaintext_secrets(&Value::Object(rest)) > 0 {
                    ConnState::Plaintext
                } else {
                    ConnState::Encrypted
                });
            }
        }
    }
    Some(if count_plaintext_secrets(data) > 0 {
        ConnState::Plaintext
    } else {
        ConnState::None
    })
}

/// Ada kunci objek non-ASCII di mana pun (folding regex JS /i
/// tanpa flag u tidak dicerminkan) -> fallback Node.
fn has_non_ascii_key(node: &Value) -> bool {
    match node {
        Value::Object(map) => map
            .iter()
            .any(|(k, v)| !k.is_ascii() || has_non_ascii_key(v)),
        Value::Array(items) => items.iter().any(has_non_ascii_key),
        _ => false,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConnState {
    Encrypted,
    Plaintext,
    None,
    Error,
}

impl ConnState {
    pub fn as_str(&self) -> &'static str {
        match self {
            ConnState::Encrypted => "encrypted",
            ConnState::Plaintext => "plaintext",
            ConnState::None => "none",
            ConnState::Error => "error",
        }
    }
}

pub enum DecryptOutcome {
    Done {
        data: Value,
        state: ConnState,
        error: Option<String>,
    },
    /// Bentuk yang tidak dicerminkan persis -> proxy Node.
    Fallback,
}

fn done(data: Value, state: ConnState, error: Option<String>) -> DecryptOutcome {
    DecryptOutcome::Done { data, state, error }
}

/// Field envelope: string apa adanya; falsy JS (null/false/0/"")
/// jadi "" (envelope.x || ""); truthy bukan string -> JS melempar
/// TypeError versi-Node -> fallback.
fn envelope_field<'a>(envelope: &'a Value, key: &str) -> Option<&'a str> {
    match envelope.get(key) {
        None | Some(Value::Null) | Some(Value::Bool(false)) => Some(""),
        Some(Value::String(s)) => Some(s),
        Some(Value::Number(n)) if n.as_f64() == Some(0.0) => Some(""),
        Some(_) => None,
    }
}

fn decrypt_secrets_map(
    envelope: &Value,
    connection_id: &str,
    source: &MasterSecretSource,
) -> Result<Value, DecryptOutcome> {
    // envelope.v !== 1 (array _yurEnc ikut ke sini: v tidak ada).
    if envelope.get("v").and_then(|v| v.as_f64()) != Some(1.0) {
        return Err(done(
            Value::Null,
            ConnState::Error,
            Some(ERR_UNKNOWN.into()),
        ));
    }
    let (Some(salt_b64), Some(iv_b64), Some(tag_b64), Some(data_b64)) = (
        envelope_field(envelope, "salt"),
        envelope_field(envelope, "iv"),
        envelope_field(envelope, "tag"),
        envelope_field(envelope, "data"),
    ) else {
        return Err(DecryptOutcome::Fallback);
    };
    let salt = node_base64_decode(salt_b64);
    let iv = node_base64_decode(iv_b64);
    let tag = node_base64_decode(tag_b64);
    let data = node_base64_decode(data_b64);
    if salt.len() != SALT_LEN || iv.len() != IV_LEN || tag.len() != TAG_LEN {
        return Err(done(Value::Null, ConnState::Error, Some(ERR_LENGTH.into())));
    }
    let kek = match connection_kek(source) {
        Ok(k) => k,
        Err(LoadError::Message(m)) => {
            return Err(done(Value::Null, ConnState::Error, Some(m)));
        }
        Err(LoadError::Fallback) => return Err(DecryptOutcome::Fallback),
    };
    let mut key = derive_connection_key(&kek, connection_id, &salt);
    let cipher = Aes256Gcm::new_from_slice(&key).expect("kunci 32 byte");
    key.iter_mut().for_each(|b| *b = 0);
    let mut plaintext = data;
    let decrypted = cipher.decrypt_in_place_detached(
        Nonce::from_slice(&iv),
        b"",
        &mut plaintext,
        Tag::from_slice(&tag),
    );
    if decrypted.is_err() {
        return Err(done(
            Value::Null,
            ConnState::Error,
            Some(ERR_DECRYPT.into()),
        ));
    }
    // JSON.parse(plaintext.toString("utf8")) JS: utf8 rusak diganti
    // U+FFFD lalu parse; serde menolak utf8 rusak -> samakan dulu.
    let text = String::from_utf8_lossy(&plaintext);
    let Ok(secrets) = serde_json::from_str::<Value>(&text) else {
        return Err(done(
            Value::Null,
            ConnState::Error,
            Some(ERR_NOT_JSON.into()),
        ));
    };
    if !secrets.is_object() {
        return Err(done(
            Value::Null,
            ConnState::Error,
            Some(ERR_NOT_OBJECT.into()),
        ));
    }
    Ok(secrets)
}

/// restoreSecrets JS. False = segmen berbahaya
/// (__proto__/constructor/prototype) -> fallback Node, Rust tidak
/// meniru prototype pollution.
fn restore_secrets(node: &mut Value, secrets: &Value) -> bool {
    let Some(map) = secrets.as_object() else {
        return true;
    };
    for (path_json, value) in map {
        let Ok(path) = serde_json::from_str::<Value>(path_json) else {
            continue;
        };
        let Some(path) = path.as_array().filter(|p| !p.is_empty()) else {
            continue;
        };
        // Segmen JS: kunci objek (string) / indeks array (string
        // angka dari collectSecrets). Segmen bukan string/angka:
        // JS meng-coerce jadi kunci; bentuk itu tidak dicerminkan.
        let mut segs: Vec<String> = Vec::with_capacity(path.len());
        for seg in path {
            match seg {
                Value::String(s) => {
                    if ["__proto__", "constructor", "prototype"].contains(&s.as_str()) {
                        return false;
                    }
                    segs.push(s.clone());
                }
                Value::Number(n) => segs.push(n.to_string()),
                _ => return false,
            }
        }
        if !restore_at(node, &segs, value) {
            return false;
        }
    }
    true
}

fn restore_at(node: &mut Value, segs: &[String], value: &Value) -> bool {
    if segs.len() > 1 {
        let next = match node {
            Value::Object(m) => m.get_mut(&segs[0]),
            Value::Array(a) => segs[0].parse::<usize>().ok().and_then(|i| a.get_mut(i)),
            _ => None,
        };
        return match next {
            Some(next) => restore_at(next, &segs[1..], value),
            None => true,
        };
    }
    let last = &segs[0];
    match node {
        Value::Object(m) => {
            m.insert(last.clone(), value.clone());
        }
        Value::Array(a) => {
            // arr["5"] = v memperpanjang dengan hole (-> null di
            // JSON); kunci non-indeks di array tidak keluar JSON.
            if let Ok(i) = last.parse::<usize>() {
                // Indeks raksasa: JS array sparse, Rust resize =
                // OOM. Bentuk itu -> fallback Node.
                if i > 1_000_000 {
                    return false;
                }
                if i >= a.len() {
                    a.resize(i + 1, Value::Null);
                }
                a[i] = value.clone();
            }
        }
        _ => {}
    }
    true
}

/// Cermin decryptConnectionData(data, connectionId).
/// `data` = hasil parseJson kolom (bisa bukan objek).
pub fn decrypt_connection_data(
    data: &Value,
    connection_id: &str,
    source: &MasterSecretSource,
) -> DecryptOutcome {
    // data || {} lalu deep copy (clone serde = JSON round-trip
    // untuk nilai yang memang dari JSON).
    let mut copy = match data {
        Value::Null | Value::Bool(false) => Value::Object(Default::default()),
        Value::Number(n) if n.as_f64() == Some(0.0) => Value::Object(Default::default()),
        Value::String(s) if s.is_empty() => Value::Object(Default::default()),
        other => other.clone(),
    };
    if has_non_ascii_key(&copy) {
        return DecryptOutcome::Fallback;
    }
    let envelope = match copy.as_object_mut() {
        Some(map) => {
            let env = map.remove("_yurEnc");
            // typeof [] === "object" di JS: array ikut envelope.
            env.filter(|e| e.is_object() || e.is_array())
        }
        None => None,
    };
    let Some(envelope) = envelope else {
        let n = count_plaintext_secrets(&copy);
        let state = if n > 0 {
            ConnState::Plaintext
        } else {
            ConnState::None
        };
        return done(copy, state, None);
    };
    match decrypt_secrets_map(&envelope, connection_id, source) {
        Ok(secrets) => {
            if !restore_secrets(&mut copy, &secrets) {
                return DecryptOutcome::Fallback;
            }
            done(copy, ConnState::Encrypted, None)
        }
        Err(DecryptOutcome::Done { state, error, .. }) => done(copy, state, error),
        Err(DecryptOutcome::Fallback) => DecryptOutcome::Fallback,
    }
}

/// Base64 standar berpadding, persis
/// `Buffer.toString("base64")` Node (envelope JS).
/// Publik untuk cek kanonis envelope batch #12.
pub fn base64_encode(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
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
        out.push(if chunk.len() > 1 {
            ALPHABET[(n >> 6) as usize & 63] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            ALPHABET[n as usize & 63] as char
        } else {
            '='
        });
    }
    out
}

/// Enkripsi secrets map subset batch mutasi #6: hanya
/// satu entri path apiKey (collect/delete generik JS
/// tidak di-port; providerSpecificData tak kosong
/// fallback Node). Cermin encryptSecretsMap JS: salt 16
/// dan iv 12 byte acak OS, HKDF per koneksi, AES-256-GCM,
/// envelope `{v:1, salt, iv, tag, data}` base64 urutan
/// kunci persis itu. None = fallback Node sebelum tulis:
/// master secret hilang/kosong/pendek/IO (Rust tidak
/// pernah membuat file master; JS yang membuat/melempar)
/// atau entropi gagal (tanpa cadangan lemah untuk
/// secret). api_key tidak pernah dilog.
pub fn encrypt_api_key_envelope(
    api_key: &str,
    connection_id: &str,
    source: &MasterSecretSource,
) -> Option<Value> {
    let kek = connection_kek(source).ok()?;
    let mut salt = [0u8; SALT_LEN];
    let mut iv = [0u8; IV_LEN];
    getrandom::fill(&mut salt).ok()?;
    getrandom::fill(&mut iv).ok()?;
    let mut key = derive_connection_key(&kek, connection_id, &salt);
    let cipher = Aes256Gcm::new_from_slice(&key).expect("kunci 32 byte");
    key.iter_mut().for_each(|b| *b = 0);
    // JSON.stringify(secrets) JS: satu kunci path apiKey.
    let mut secrets = serde_json::Map::new();
    secrets.insert("[\"apiKey\"]".into(), Value::String(api_key.to_string()));
    let mut buffer = Value::Object(secrets).to_string().into_bytes();
    let tag = cipher
        .encrypt_in_place_detached(Nonce::from_slice(&iv), b"", &mut buffer)
        .ok()?;
    let mut envelope = serde_json::Map::new();
    envelope.insert("v".into(), Value::from(1));
    envelope.insert("salt".into(), Value::String(base64_encode(&salt)));
    envelope.insert("iv".into(), Value::String(base64_encode(&iv)));
    envelope.insert("tag".into(), Value::String(base64_encode(&tag)));
    envelope.insert("data".into(), Value::String(base64_encode(&buffer)));
    Some(Value::Object(envelope))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn node_base64_lenient() {
        // Vektor dari Node Buffer.from(s, "base64") hidup.
        assert_eq!(node_base64_decode("aGVsbG8="), b"hello");
        assert_eq!(node_base64_decode("aGVsbG8"), b"hello");
        assert_eq!(node_base64_decode("aGVs bG8="), b"hello");
        assert_eq!(node_base64_decode("aGVsbG8=extra"), b"hello");
        assert_eq!(node_base64_decode("-_-_"), vec![0xfb, 0xff, 0xbf]);
        assert_eq!(node_base64_decode("+/+/"), vec![0xfb, 0xff, 0xbf]);
        assert_eq!(node_base64_decode("a"), Vec::<u8>::new());
        assert_eq!(node_base64_decode("ab"), vec![0x69]);
        assert_eq!(node_base64_decode("abc"), vec![0x69, 0xb7]);
        assert_eq!(node_base64_decode("ab=c"), vec![0x69]);
        assert_eq!(node_base64_decode("####"), Vec::<u8>::new());
    }

    #[test]
    fn secret_field_names() {
        for k in [
            "apiKey",
            "x-api-key",
            "myToken2",
            "client_secret",
            "cookieJar",
        ] {
            assert!(is_secret_field(k), "{k}");
        }
        for k in ["name", "baseUrl", "proxyPoolId", "model"] {
            assert!(!is_secret_field(k), "{k}");
        }
    }

    #[test]
    fn base64_encode_vektor_node() {
        // Buffer.from(bytes).toString("base64") Node.
        assert_eq!(base64_encode(&[]), "");
        assert_eq!(base64_encode(&[0]), "AA==");
        assert_eq!(base64_encode(&[0, 0]), "AAA=");
        assert_eq!(base64_encode(&[251, 255, 254]), "+//+");
        assert_eq!(base64_encode(b"hello?"), "aGVsbG8/");
    }

    #[test]
    fn encrypt_roundtrip_envelope_persis_js() {
        let src = MasterSecretSource {
            env_secret: Some("master-tes-0123456789abcdef0123456789".into()),
            data_dir: None,
        };
        let envelope =
            encrypt_api_key_envelope("sk-tes-rahasia", "conn-1", &src).expect("master env sah");
        // Urutan kunci + panjang salt/iv/tag persis JS.
        let keys: Vec<&str> = envelope
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(keys, ["v", "salt", "iv", "tag", "data"]);
        assert_eq!(envelope["v"], 1);
        assert_eq!(
            node_base64_decode(envelope["salt"].as_str().unwrap()).len(),
            16
        );
        assert_eq!(
            node_base64_decode(envelope["iv"].as_str().unwrap()).len(),
            12
        );
        assert_eq!(
            node_base64_decode(envelope["tag"].as_str().unwrap()).len(),
            16
        );
        assert!(!envelope.to_string().contains("sk-tes-rahasia"));
        // Dekripsi jalur baca mengembalikan apiKey persis.
        let data = json!({"testStatus": "unknown", "_yurEnc": envelope});
        match decrypt_connection_data(&data, "conn-1", &src) {
            DecryptOutcome::Done { data, state, .. } => {
                assert_eq!(state, ConnState::Encrypted);
                assert_eq!(data["apiKey"], "sk-tes-rahasia");
                assert_eq!(data["testStatus"], "unknown");
            }
            _ => panic!("fallback tak terduga"),
        }
        // Id koneksi beda = kunci beda = gagal dekripsi.
        let envelope2 = encrypt_api_key_envelope("sk-tes-rahasia", "conn-1", &src).unwrap();
        match decrypt_connection_data(&json!({"_yurEnc": envelope2}), "conn-2", &src) {
            DecryptOutcome::Done { state, .. } => assert_eq!(state, ConnState::Error),
            _ => panic!("fallback tak terduga"),
        }
    }

    #[test]
    fn encrypt_master_hilang_pendek_fallback() {
        // Tanpa env + tanpa data_dir: None (Node yang membuat
        // file master), bukan secret karangan Rust.
        let none = MasterSecretSource {
            env_secret: None,
            data_dir: None,
        };
        assert!(encrypt_api_key_envelope("sk-x", "c1", &none).is_none());
        // Env <32 byte: JS melempar; Rust fallback ke Node.
        let short = MasterSecretSource {
            env_secret: Some("pendek".into()),
            data_dir: None,
        };
        assert!(encrypt_api_key_envelope("sk-x", "c1", &short).is_none());
        // Env kosong = tidak ada (cermin if JS), jatuh ke file.
        let empty = MasterSecretSource {
            env_secret: Some(String::new()),
            data_dir: None,
        };
        assert!(encrypt_api_key_envelope("sk-x", "c1", &empty).is_none());
    }

    #[test]
    fn plaintext_and_none_states() {
        let src = MasterSecretSource {
            env_secret: None,
            data_dir: None,
        };
        match decrypt_connection_data(
            &json!({"apiKey": "sk-x", "_yurEnc": "bukan-objek"}),
            "c1",
            &src,
        ) {
            DecryptOutcome::Done { data, state, .. } => {
                assert_eq!(state, ConnState::Plaintext);
                assert!(data.get("_yurEnc").is_none());
            }
            _ => panic!("fallback tak terduga"),
        }
        match decrypt_connection_data(&json!({"name": "x"}), "c1", &src) {
            DecryptOutcome::Done { state, .. } => assert_eq!(state, ConnState::None),
            _ => panic!("fallback tak terduga"),
        }
        // _yurEnc array = envelope rusak di JS (typeof [] object).
        match decrypt_connection_data(&json!({"_yurEnc": []}), "c1", &src) {
            DecryptOutcome::Done { state, error, .. } => {
                assert_eq!(state, ConnState::Error);
                assert_eq!(error.as_deref(), Some(ERR_UNKNOWN));
            }
            _ => panic!("fallback tak terduga"),
        }
    }
}
