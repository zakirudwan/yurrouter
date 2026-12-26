//! Batch API #48: GET /api/translator/load read-only
//! (docs/rust-translator-load-spec.md). Cermin persis
//! `src/app/api/translator/load/route.js`:
//! `searchParams.get("file")` -> allowlist 8 nama file persis,
//! lalu baca `<cwd>/logs/translator/<file>` sebagai UTF-8.
//! Status 400 (parameter kosong / nama tidak diizinkan),
//! 404 (tidak ada), 200 `{success:true, content}`. Apa pun yang
//! tidak bisa dicerminkan persis (cwd tak tersedia, path ada
//! tetapi bukan file biasa, error baca, non-UTF8) -> None =
//! fallback Node utuh. Tidak pernah menulis/menghapus apa pun.

use serde_json::{Map, Value};
use std::path::Path;

/// Allowlist persis `allowedFiles` di route.js.
pub const ALLOWED_FILES: [&str; 8] = [
    "1_req_client.json",
    "2_req_source.json",
    "3_req_openai.json",
    "4_req_target.json",
    "5_res_provider.txt",
    "6_res_openai.txt",
    "7_res_client.txt",
    "7_res_client.json",
];

fn error_response(status: u16, message: &str) -> (u16, Value) {
    let mut map = Map::new();
    map.insert("success".into(), Value::Bool(false));
    map.insert("error".into(), Value::String(message.to_string()));
    (status, Value::Object(map))
}

fn success_response(content: String) -> (u16, Value) {
    let mut map = Map::new();
    map.insert("success".into(), Value::Bool(true));
    map.insert("content".into(), Value::String(content));
    (200, Value::Object(map))
}

/// Bagian murni route GET dengan direktori kerja eksplisit
/// (`base` = `process.cwd()` JS). `file` = nilai pertama query
/// `file` yang sudah di-decode, atau None bila tidak ada.
pub fn response_in(base: &Path, file: Option<&str>) -> Option<(u16, Value)> {
    let Some(file) = file else {
        return Some(error_response(400, "File parameter required"));
    };
    if file.is_empty() {
        return Some(error_response(400, "File parameter required"));
    }
    if !ALLOWED_FILES.contains(&file) {
        return Some(error_response(400, "Invalid file name"));
    }
    let file_path = base.join("logs").join("translator").join(file);
    // fs.existsSync: false untuk apa pun yang gagal di-stat
    // (termasuk error izin) -> 404 seperti route.js.
    let Ok(meta) = std::fs::metadata(&file_path) else {
        return Some(error_response(404, "File not found"));
    };
    // existsSync true tetapi bukan file biasa (direktori dsb)
    // -> readFileSync JS melempar error OS-specific; biar Node
    // yang membentuk pesan 500 persis.
    if !meta.is_file() {
        return None;
    }
    // readFileSync utf-8 mengganti byte invalid; Rust fallback
    // Node daripada menebak hasil decode.
    let bytes = std::fs::read(&file_path).ok()?;
    let content = String::from_utf8(bytes).ok()?;
    Some(success_response(content))
}

/// Route GET memakai cwd proses. None = fallback Node utuh.
pub fn route_response(file: Option<&str>) -> Option<(u16, Value)> {
    let cwd = std::env::current_dir().ok()?;
    // cwd non-UTF8: process.cwd() JS memakai string UTF-8;
    // biar Node saja yang menentukan path persis.
    cwd.to_str()?;
    response_in(&cwd, file)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_base(name: &str) -> std::path::PathBuf {
        let dir =
            std::env::temp_dir().join(format!("yur-translator-load-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("logs").join("translator")).unwrap();
        dir
    }

    #[test]
    fn allowlist_matches_route_order() {
        assert_eq!(
            ALLOWED_FILES,
            [
                "1_req_client.json",
                "2_req_source.json",
                "3_req_openai.json",
                "4_req_target.json",
                "5_res_provider.txt",
                "6_res_openai.txt",
                "7_res_client.txt",
                "7_res_client.json",
            ]
        );
    }

    #[test]
    fn missing_or_empty_file_is_400() {
        let base = temp_base("empty");
        let want = (
            400,
            json!({"success": false, "error": "File parameter required"}),
        );
        assert_eq!(response_in(&base, None), Some(want.clone()));
        assert_eq!(response_in(&base, Some("")), Some(want));
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn disallowed_names_are_400() {
        let base = temp_base("invalid");
        let want = (400, json!({"success": false, "error": "Invalid file name"}));
        for name in [
            "8_lain.json",
            "../1_req_client.json",
            "1_req_client.json/",
            "1_req_client.json\0",
            "/etc/passwd",
            "1_REQ_CLIENT.JSON",
        ] {
            assert_eq!(response_in(&base, Some(name)), Some(want.clone()));
        }
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn missing_file_is_404() {
        let base = temp_base("missing");
        assert_eq!(
            response_in(&base, Some("1_req_client.json")),
            Some((404, json!({"success": false, "error": "File not found"})))
        );
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn valid_file_returns_content_in_key_order() {
        let base = temp_base("valid");
        let content = "line1\n\"quoted\" \u{e9} \u{1f600}\n\ttab\0nul";
        std::fs::write(
            base.join("logs/translator/7_res_client.json"),
            content.as_bytes(),
        )
        .unwrap();
        let (status, body) = response_in(&base, Some("7_res_client.json")).unwrap();
        assert_eq!(status, 200);
        assert_eq!(body, json!({"success": true, "content": content}));
        let keys: Vec<&str> = body
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(keys, ["success", "content"]);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn empty_file_is_success_empty_content() {
        let base = temp_base("emptyfile");
        std::fs::write(base.join("logs/translator/2_req_source.json"), b"").unwrap();
        assert_eq!(
            response_in(&base, Some("2_req_source.json")),
            Some((200, json!({"success": true, "content": ""})))
        );
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn directory_or_invalid_utf8_falls_back() {
        let base = temp_base("fallback");
        std::fs::create_dir(base.join("logs/translator/3_req_openai.json")).unwrap();
        assert_eq!(response_in(&base, Some("3_req_openai.json")), None);
        std::fs::write(base.join("logs/translator/4_req_target.json"), [0xff, 0xfe]).unwrap();
        assert_eq!(response_in(&base, Some("4_req_target.json")), None);
        let _ = std::fs::remove_dir_all(&base);
    }
}
