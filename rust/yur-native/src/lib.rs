//! YurRouter native addon — R0 (Fase 4, 2 Des 2026).
//!
//! End state: **bindings**. Caller JS tetap mengimpor lewat
//! `src/lib/yur/native.js` untuk selamanya; permukaan binding ini API
//! publik, bukan scaffold sementara. Loader itu yang memutuskan addon
//! dipakai atau fallback JS identik — crate ini tidak pernah wajib ada.
//!
//! R0 sengaja hanya `hello()`: membuktikan rantai build napi-rs →
//! `.node` → dimuat Node → fallback saat binary tidak ada, sebelum
//! unit panas pertama (tokenizer/masking) di-port satu per satu
//! mengikuti rust-anything (record → port → diff → bench → gate).

use napi_derive::napi;

/// String yang sama persis dengan fallback JS di `src/lib/yur/native.js`.
/// Loader memvalidasi nilai ini saat memuat addon; kalau beda, addon
/// dianggap gagal muat dan fallback yang dipakai.
pub const HELLO: &str = "hello from yur-native";

/// Logika murni, terpisah dari binding supaya bisa diuji `cargo test`
/// tanpa Node. Unit berikutnya mengikuti pola yang sama: fungsi murni
/// di sini (atau modulnya), wrapper `#[napi]` tipis di atasnya.
pub fn hello_string() -> String {
    HELLO.to_owned()
}

#[napi]
pub fn hello() -> String {
    hello_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hello_matches_js_fallback() {
        assert_eq!(hello_string(), "hello from yur-native");
    }
}
