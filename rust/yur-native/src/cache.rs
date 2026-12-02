//! R2 unit 1 — hash kunci cache exact-match (responseCache.js).
//! SHA-256 standar (crate `sha2`, deteksi SHA-NI saat runtime);
//! `stableStringify` tetap di JS karena semantik JSON JS-nya,
//! yang menyeberang hanya string hasil akhirnya.

use sha2::{Digest, Sha256};

fn hex_digest(parts: &[&str]) -> String {
    let mut hash = Sha256::new();
    for part in parts {
        hash.update(part.as_bytes());
    }
    hex_encode(&hash.finalize())
}

fn hex_encode(digest: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0xF) as usize] as char);
    }
    out
}

/// `createHash("sha256").update(text, "utf8").digest("hex")`.
pub fn sha256_hex(text: &str) -> String {
    hex_digest(&[text])
}

/// Inti `buildResponseCacheKey`: prefix tenant (bila ada) + model +
/// JSON stabil field terpilih. `tenant`/`model` sudah dinormalisasi
/// wrapper JS (`String(tenantId || sessionId || "")` dsb.).
pub fn response_cache_key(tenant: &str, model: &str, stable_json: &str) -> String {
    let mut hash = Sha256::new();
    if !tenant.is_empty() {
        hash.update(b"tenant:");
        hash.update(tenant.as_bytes());
        hash.update(b"\n");
    }
    hash.update(b"model:");
    hash.update(model.as_bytes());
    hash.update(b"\n");
    hash.update(stable_json.as_bytes());
    hex_encode(&hash.finalize())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha256_known_vectors() {
        // Vektor FIPS 180-4.
        assert_eq!(
            sha256_hex(""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256_hex("abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            sha256_hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
            "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
        );
    }

    #[test]
    fn cache_key_shape() {
        // Tanpa tenant tidak ada baris tenant; dengan tenant beda kunci.
        let a = response_cache_key("", "m1", "{\"messages\":[]}");
        let b = response_cache_key("t1", "m1", "{\"messages\":[]}");
        assert_eq!(a.len(), 64);
        assert_ne!(a, b);
        assert_eq!(a, sha256_hex("model:m1\n{\"messages\":[]}"));
        assert_eq!(b, sha256_hex("tenant:t1\nmodel:m1\n{\"messages\":[]}"));
    }
}
