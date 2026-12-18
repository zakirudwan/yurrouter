//! Batch API #26: GET /api/tunnel/status read-only aman
//! via kanal state Node (docs/rust-tunnel-status-spec.md).
//! State proses Node (probe cloudflared/tailscale +
//! download) datang dari GET /api/yur/internal/
//! tunnel-state token state per-proses; assembly
//! settings DB + DATA_DIR/tunnel/state.json di sini
//! murni, cermin cloudflare/manager.js
//! getTunnelStatus + tailscale/manager.js
//! getTailscaleStatus + route status ({tunnel,
//! tailscale, download}, urutan kunci persis). Apa pun
//! di luar subset pasti -> None = fallback Node utuh.
//! Nol notify/mutasi: file hanya dibaca.

use serde_json::{json, Map, Value};
use std::collections::HashSet;
use std::io::Read;
use std::path::Path;

use crate::usage::{has_lone_surrogate_escape, has_overflow_number, json_depth};

/// Cap body snapshot internal (fetch di main.rs) dan
/// file state.json: snapshot sah < 200 byte, state.json
/// sah {shortId, tunnelUrl} kecil.
pub const STATE_CAP_BYTES: usize = 64 * 1024;
/// progress download JS = Math.round(persen); server
/// yang berbohong soal content-length bisa membuatnya
/// >100, di atas cap ini fallback Node.
const PROGRESS_MAX: u64 = 100_000;

/// Snapshot tri-state kanal tunnel-state v1 tervalidasi
/// ketat: boolean = hasil probe, None = manager JS
/// tidak memprobe karena gating settings (null).
pub struct NodeState {
    pub tunnel_running: Option<bool>,
    pub tailscale_logged_in: Option<bool>,
    pub tailscale_running: Option<bool>,
    pub downloading: bool,
    pub progress: u64,
}

fn tri_state(v: &Value) -> Option<Option<bool>> {
    match v {
        Value::Bool(b) => Some(Some(*b)),
        Value::Null => Some(None),
        _ => None,
    }
}

/// Parse + validasi payload kanal tunnel-state dari
/// byte mentah: kunci duplikat (termasuk varian escape
/// \u), lone surrogate, angka overflow, nesting dalam,
/// kunci ekstra/hilang, v != 1, tri-state bukan
/// boolean/null, download bukan {downloading:boolean,
/// progress:integer 0..=cap} = None (fallback Node).
pub fn parse_node_state(bytes: &[u8]) -> Option<NodeState> {
    let text = std::str::from_utf8(bytes).ok()?;
    if json_depth(text) > 100
        || has_lone_surrogate_escape(text)
        || has_overflow_number(text)
        || has_duplicate_keys(text)
    {
        return None;
    }
    let value: Value = serde_json::from_str(text).ok()?;
    let obj = value.as_object()?;
    if obj.len() != 5 || obj.get("v")?.as_u64() != Some(1) {
        return None;
    }
    let download = obj.get("download")?.as_object()?;
    if download.len() != 2 {
        return None;
    }
    Some(NodeState {
        tunnel_running: tri_state(obj.get("tunnelRunning")?)?,
        tailscale_logged_in: tri_state(obj.get("tailscaleLoggedIn")?)?,
        tailscale_running: tri_state(obj.get("tailscaleRunning")?)?,
        downloading: download.get("downloading")?.as_bool()?,
        progress: download
            .get("progress")?
            .as_u64()
            .filter(|p| *p <= PROGRESS_MAX)?,
    })
}

/// Kunci duplikat di objek mana pun (terdekode escape,
/// jadi "v" dan "\u0076" sama). JSON rusak = true
/// (pemanggil fallback; serde yang memutuskan sintaks
/// untuk jalur lain).
fn has_duplicate_keys(s: &str) -> bool {
    fn skip_ws(b: &[u8], i: &mut usize) {
        while *i < b.len() && matches!(b[*i], b' ' | b'\t' | b'\n' | b'\r') {
            *i += 1;
        }
    }
    fn parse_string(b: &[u8], i: &mut usize) -> Option<String> {
        if b.get(*i) != Some(&b'"') {
            return None;
        }
        *i += 1;
        let mut out = String::new();
        loop {
            let c = *b.get(*i)?;
            *i += 1;
            match c {
                b'"' => return Some(out),
                b'\\' => {
                    let e = *b.get(*i)?;
                    *i += 1;
                    match e {
                        b'"' => out.push('"'),
                        b'\\' => out.push('\\'),
                        b'/' => out.push('/'),
                        b'b' => out.push('\u{8}'),
                        b'f' => out.push('\u{c}'),
                        b'n' => out.push('\n'),
                        b'r' => out.push('\r'),
                        b't' => out.push('\t'),
                        b'u' => {
                            let hex = |b: &[u8], i: &usize| -> Option<u32> {
                                u32::from_str_radix(
                                    std::str::from_utf8(b.get(*i..*i + 4)?).ok()?,
                                    16,
                                )
                                .ok()
                            };
                            let mut n = hex(b, i)?;
                            *i += 4;
                            if (0xD800..0xDC00).contains(&n)
                                && b.get(*i) == Some(&b'\\')
                                && b.get(*i + 1) == Some(&b'u')
                            {
                                if let Some(m) = hex(b, &(*i + 2)) {
                                    if (0xDC00..0xE000).contains(&m) {
                                        n = 0x10000 + ((n - 0xD800) << 10) + (m - 0xDC00);
                                        *i += 6;
                                    }
                                }
                            }
                            out.push(char::from_u32(n).unwrap_or('\u{fffd}'));
                        }
                        _ => return None,
                    }
                }
                _ => {
                    // Byte UTF-8 mentah: kumpulkan satu char.
                    let start = *i - 1;
                    let rest = std::str::from_utf8(&b[start..]).ok()?;
                    let ch = rest.chars().next()?;
                    out.push(ch);
                    *i = start + ch.len_utf8();
                }
            }
        }
    }
    fn parse_value(b: &[u8], i: &mut usize, depth: usize) -> Option<bool> {
        // true = ada duplikat.
        if depth > 100 {
            return None;
        }
        skip_ws(b, i);
        match b.get(*i)? {
            b'{' => {
                *i += 1;
                let mut keys = HashSet::new();
                let mut dup = false;
                skip_ws(b, i);
                if b.get(*i) == Some(&b'}') {
                    *i += 1;
                    return Some(false);
                }
                loop {
                    skip_ws(b, i);
                    let key = parse_string(b, i)?;
                    if !keys.insert(key) {
                        dup = true;
                    }
                    skip_ws(b, i);
                    if b.get(*i) != Some(&b':') {
                        return None;
                    }
                    *i += 1;
                    dup |= parse_value(b, i, depth + 1)?;
                    skip_ws(b, i);
                    match b.get(*i)? {
                        b',' => *i += 1,
                        b'}' => {
                            *i += 1;
                            return Some(dup);
                        }
                        _ => return None,
                    }
                }
            }
            b'[' => {
                *i += 1;
                let mut dup = false;
                skip_ws(b, i);
                if b.get(*i) == Some(&b']') {
                    *i += 1;
                    return Some(false);
                }
                loop {
                    dup |= parse_value(b, i, depth + 1)?;
                    skip_ws(b, i);
                    match b.get(*i)? {
                        b',' => *i += 1,
                        b']' => {
                            *i += 1;
                            return Some(dup);
                        }
                        _ => return None,
                    }
                }
            }
            b'"' => {
                parse_string(b, i)?;
                Some(false)
            }
            _ => {
                // Literal angka/true/false/null: telan
                // sampai pemisah struktural.
                while *i < b.len()
                    && !matches!(b[*i], b',' | b'}' | b']' | b' ' | b'\t' | b'\n' | b'\r')
                {
                    *i += 1;
                }
                Some(false)
            }
        }
    }
    let b = s.as_bytes();
    let mut i = 0;
    match parse_value(b, &mut i, 0) {
        Some(dup) => {
            skip_ws(b, &mut i);
            dup || i != b.len()
        }
        None => true,
    }
}

/// JS `x || ""` subset pasti: string apa adanya, falsy
/// (absen/null/false/""/0) jadi "", truthy bukan-string
/// (angka/objek/array/true) = None fallback (koersi
/// template/JSON JS tidak ditebak).
fn js_or_empty(v: Option<&Value>) -> Option<String> {
    match v {
        None | Some(Value::Null) | Some(Value::Bool(false)) => Some(String::new()),
        Some(Value::String(s)) => Some(s.clone()),
        Some(Value::Number(n)) if n.as_f64() == Some(0.0) => Some(String::new()),
        Some(_) => None,
    }
}

enum StateFile {
    Missing,
    Text(String),
    Fallback,
}

/// Baca DATA_DIR/tunnel/state.json cap 64 KiB: ENOENT =
/// Missing (loadState null), error lain/bukan file/
/// cap/UTF-8 rusak = Fallback.
fn read_state_file(path: &Path) -> StateFile {
    let meta = match std::fs::metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return StateFile::Missing,
        Err(_) => return StateFile::Fallback,
    };
    if !meta.is_file() || meta.len() > STATE_CAP_BYTES as u64 {
        return StateFile::Fallback;
    }
    let mut buf = Vec::new();
    let read = std::fs::File::open(path)
        .and_then(|f| f.take(STATE_CAP_BYTES as u64 + 1).read_to_end(&mut buf));
    match read {
        Ok(_) if buf.len() > STATE_CAP_BYTES => StateFile::Fallback,
        Ok(_) => match String::from_utf8(buf) {
            Ok(text) => StateFile::Text(text),
            Err(_) => StateFile::Fallback,
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => StateFile::Missing,
        Err(_) => StateFile::Fallback,
    }
}

/// (shortId, tunnelUrl) cermin loadState + manager:
/// file hilang/korup/bukan objek = ("", "") persis
/// `state?.shortId || ""`; bentuk yang serde dan JS
/// beda tafsir (lone surrogate, overflow, nesting
/// dalam) = None fallback. Duplikat kunci: terakhir
/// menang, sama persis JSON.parse.
fn state_file_fields(data_dir: &Path) -> Option<(String, String)> {
    let path = data_dir.join("tunnel").join("state.json");
    let text = match read_state_file(&path) {
        StateFile::Missing => return Some((String::new(), String::new())),
        StateFile::Text(t) => t,
        StateFile::Fallback => return None,
    };
    if json_depth(&text) > 100 || has_lone_surrogate_escape(&text) || has_overflow_number(&text) {
        return None;
    }
    match serde_json::from_str::<Value>(&text) {
        Err(_) => Some((String::new(), String::new())),
        Ok(Value::Object(map)) => Some((
            js_or_empty(map.get("shortId"))?,
            js_or_empty(map.get("tunnelUrl"))?,
        )),
        Ok(_) => Some((String::new(), String::new())),
    }
}

/// Assembly GET /api/tunnel/status persis route JS:
/// {tunnel, tailscale, download} urutan kunci manager.
/// `merged` = settings DB ter-merge default; `state` =
/// snapshot kanal Node; `data_dir` = subset DATA_DIR
/// pasti (pxpipe::data_dir_subset), None = fallback.
/// Skew settings antara snapshot Node dan DB Rust:
/// nilai probe yang dibutuhkan tapi null (enabled di
/// DB, tidak diprobe Node) = None fallback; sebaliknya
/// probe ada tapi settings mati = diabaikan persis
/// gating manager (running/loggedIn false).
pub fn status_response(
    merged: &Value,
    state: &NodeState,
    data_dir: Option<&Path>,
) -> Option<Value> {
    let tunnel_settings_enabled = merged.get("tunnelEnabled") == Some(&Value::Bool(true));
    let tailscale_settings_enabled = merged.get("tailscaleEnabled") == Some(&Value::Bool(true));
    let tailscale_url = js_or_empty(merged.get("tailscaleUrl"))?;
    let (short_id, tunnel_url) = state_file_fields(data_dir?)?;

    let tunnel_running = if tunnel_settings_enabled {
        state.tunnel_running?
    } else {
        false
    };
    let tailscale_logged_in = if tailscale_settings_enabled {
        state.tailscale_logged_in?
    } else {
        false
    };
    let tailscale_running = if tailscale_logged_in {
        state.tailscale_running?
    } else {
        false
    };
    let public_url = if short_id.is_empty() {
        String::new()
    } else {
        format!("https://r{short_id}.abc-tunnel.us")
    };

    let mut tunnel = Map::new();
    tunnel.insert(
        "enabled".into(),
        json!(tunnel_settings_enabled && tunnel_running),
    );
    tunnel.insert("settingsEnabled".into(), json!(tunnel_settings_enabled));
    tunnel.insert("tunnelUrl".into(), json!(tunnel_url));
    tunnel.insert("shortId".into(), json!(short_id));
    tunnel.insert("publicUrl".into(), json!(public_url));
    tunnel.insert("running".into(), json!(tunnel_running));

    let mut tailscale = Map::new();
    tailscale.insert(
        "enabled".into(),
        json!(tailscale_settings_enabled && tailscale_running),
    );
    tailscale.insert("settingsEnabled".into(), json!(tailscale_settings_enabled));
    tailscale.insert("tunnelUrl".into(), json!(tailscale_url));
    tailscale.insert("running".into(), json!(tailscale_running));
    tailscale.insert("loggedIn".into(), json!(tailscale_logged_in));

    let mut download = Map::new();
    download.insert("downloading".into(), json!(state.downloading));
    download.insert("progress".into(), json!(state.progress));

    let mut out = Map::new();
    out.insert("tunnel".into(), Value::Object(tunnel));
    out.insert("tailscale".into(), Value::Object(tailscale));
    out.insert("download".into(), Value::Object(download));
    Some(Value::Object(out))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn state(
        tunnel_running: Option<bool>,
        logged_in: Option<bool>,
        running: Option<bool>,
    ) -> NodeState {
        NodeState {
            tunnel_running,
            tailscale_logged_in: logged_in,
            tailscale_running: running,
            downloading: false,
            progress: 0,
        }
    }

    fn temp_data_dir(tag: &str, state_json: Option<&str>) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "yur-tunnel-status-test-{}-{tag}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("tunnel")).unwrap();
        if let Some(content) = state_json {
            std::fs::write(dir.join("tunnel").join("state.json"), content).unwrap();
        }
        dir
    }

    #[test]
    fn assembly_on_off_dan_urutan_kunci_persis_js() {
        let dir = temp_data_dir(
            "on",
            Some(r#"{"shortId":"abc234","tunnelUrl":"https://x.trycloudflare.com"}"#),
        );
        let merged = json!({
            "tunnelEnabled": true,
            "tailscaleEnabled": true,
            "tailscaleUrl": "https://host.ts.net",
        });
        let mut st = state(Some(true), Some(true), Some(true));
        st.downloading = true;
        st.progress = 42;
        let out = status_response(&merged, &st, Some(&dir)).unwrap();
        assert_eq!(
            out.to_string(),
            r#"{"tunnel":{"enabled":true,"settingsEnabled":true,"tunnelUrl":"https://x.trycloudflare.com","shortId":"abc234","publicUrl":"https://rabc234.abc-tunnel.us","running":true},"tailscale":{"enabled":true,"settingsEnabled":true,"tunnelUrl":"https://host.ts.net","running":true,"loggedIn":true},"download":{"downloading":true,"progress":42}}"#
        );
        // Mati semua: probe null (tidak diprobe), URL
        // state/settings tetap keluar persis manager.
        let merged_off = json!({
            "tunnelEnabled": false,
            "tailscaleEnabled": false,
            "tailscaleUrl": "https://host.ts.net",
        });
        let out = status_response(&merged_off, &state(None, None, None), Some(&dir)).unwrap();
        assert_eq!(out["tunnel"]["enabled"], json!(false));
        assert_eq!(out["tunnel"]["running"], json!(false));
        assert_eq!(out["tunnel"]["shortId"], json!("abc234"));
        assert_eq!(out["tailscale"]["loggedIn"], json!(false));
        assert_eq!(out["tailscale"]["tunnelUrl"], json!("https://host.ts.net"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn gating_dan_skew_null_enabled_fallback() {
        let dir = temp_data_dir("skew", None);
        let on = json!({"tunnelEnabled": true, "tailscaleEnabled": true});
        // Enabled di DB tapi snapshot null (skew) = None.
        assert!(status_response(&on, &state(None, Some(true), Some(true)), Some(&dir)).is_none());
        assert!(status_response(&on, &state(Some(true), None, None), Some(&dir)).is_none());
        assert!(status_response(&on, &state(Some(true), Some(true), None), Some(&dir)).is_none());
        // LoggedIn false: running null normal, running
        // true inkonsisten diabaikan (short-circuit JS).
        let out = status_response(&on, &state(Some(false), Some(false), None), Some(&dir)).unwrap();
        assert_eq!(out["tailscale"]["running"], json!(false));
        let out = status_response(
            &on,
            &state(Some(false), Some(false), Some(true)),
            Some(&dir),
        )
        .unwrap();
        assert_eq!(out["tailscale"]["enabled"], json!(false));
        assert_eq!(out["tailscale"]["running"], json!(false));
        // Settings mati tapi probe ada (skew sebaliknya):
        // diabaikan persis gating manager.
        let off = json!({"tunnelEnabled": false, "tailscaleEnabled": false});
        let out =
            status_response(&off, &state(Some(true), Some(true), Some(true)), Some(&dir)).unwrap();
        assert_eq!(out["tunnel"]["running"], json!(false));
        assert_eq!(out["tailscale"]["loggedIn"], json!(false));
        // tunnelEnabled bukan boolean true persis = mati.
        let weird = json!({"tunnelEnabled": "true", "tailscaleEnabled": 1});
        let out = status_response(&weird, &state(None, None, None), Some(&dir)).unwrap();
        assert_eq!(out["tunnel"]["settingsEnabled"], json!(false));
        assert_eq!(out["tailscale"]["settingsEnabled"], json!(false));
        // DATA_DIR tidak pasti = fallback.
        assert!(status_response(&off, &state(None, None, None), None).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn state_json_aneh_subset() {
        let merged = json!({});
        let st = state(None, None, None);
        for (tag, content, want) in [
            ("hilang", None, Some(("", ""))),
            ("korup", Some("bukan-json"), Some(("", ""))),
            ("null", Some("null"), Some(("", ""))),
            ("array", Some("[1,2]"), Some(("", ""))),
            ("string", Some("\"teks\""), Some(("", ""))),
            (
                "falsy",
                Some(r#"{"shortId":false,"tunnelUrl":0}"#),
                Some(("", "")),
            ),
            (
                "duplikat-terakhir-menang",
                Some(r#"{"shortId":"lamaaa","shortId":"baruuu","tunnelUrl":"https://u"}"#),
                Some(("baruuu", "https://u")),
            ),
            ("shortid-angka", Some(r#"{"shortId":123}"#), None),
            ("url-objek", Some(r#"{"tunnelUrl":{"x":1}}"#), None),
            ("surrogate", Some(r#"{"shortId":"\ud800"}"#), None),
            ("overflow", Some(r#"{"shortId":1e999}"#), None),
        ] {
            let dir = temp_data_dir(tag, content);
            let out = status_response(&merged, &st, Some(&dir));
            match want {
                Some((short_id, url)) => {
                    let out = out.unwrap_or_else(|| panic!("{tag} harusnya Rust"));
                    assert_eq!(out["tunnel"]["shortId"], json!(short_id), "{tag}");
                    assert_eq!(out["tunnel"]["tunnelUrl"], json!(url), "{tag}");
                }
                None => assert!(out.is_none(), "{tag} harusnya fallback"),
            }
            let _ = std::fs::remove_dir_all(&dir);
        }
        // tailscaleUrl truthy bukan string = fallback.
        let dir = temp_data_dir("tsurl", None);
        assert!(status_response(&json!({"tailscaleUrl": 42}), &st, Some(&dir)).is_none());
        let out = status_response(&json!({"tailscaleUrl": null}), &st, Some(&dir)).unwrap();
        assert_eq!(out["tailscale"]["tunnelUrl"], json!(""));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn parse_node_state_ketat() {
        let ok = br#"{"v":1,"tunnelRunning":true,"tailscaleLoggedIn":null,"tailscaleRunning":null,"download":{"downloading":true,"progress":100}}"#;
        let st = parse_node_state(ok).unwrap();
        assert_eq!(st.tunnel_running, Some(true));
        assert_eq!(st.tailscale_logged_in, None);
        assert!(st.downloading);
        assert_eq!(st.progress, 100);
        for bad in [
            // v salah / kunci ekstra / hilang.
            br#"{"v":2,"tunnelRunning":true,"tailscaleLoggedIn":null,"tailscaleRunning":null,"download":{"downloading":false,"progress":0}}"#.as_slice(),
            br#"{"v":1,"tunnelRunning":true,"tailscaleLoggedIn":null,"tailscaleRunning":null,"download":{"downloading":false,"progress":0},"url":"https://x"}"#.as_slice(),
            br#"{"v":1,"tunnelRunning":true,"tailscaleLoggedIn":null,"download":{"downloading":false,"progress":0}}"#.as_slice(),
            // Tri-state bukan boolean/null.
            br#"{"v":1,"tunnelRunning":"yes","tailscaleLoggedIn":null,"tailscaleRunning":null,"download":{"downloading":false,"progress":0}}"#.as_slice(),
            br#"{"v":1,"tunnelRunning":1,"tailscaleLoggedIn":null,"tailscaleRunning":null,"download":{"downloading":false,"progress":0}}"#.as_slice(),
            // Download aneh.
            br#"{"v":1,"tunnelRunning":null,"tailscaleLoggedIn":null,"tailscaleRunning":null,"download":{"downloading":"no","progress":0}}"#.as_slice(),
            br#"{"v":1,"tunnelRunning":null,"tailscaleLoggedIn":null,"tailscaleRunning":null,"download":{"downloading":false,"progress":-1}}"#.as_slice(),
            br#"{"v":1,"tunnelRunning":null,"tailscaleLoggedIn":null,"tailscaleRunning":null,"download":{"downloading":false,"progress":42.5}}"#.as_slice(),
            br#"{"v":1,"tunnelRunning":null,"tailscaleLoggedIn":null,"tailscaleRunning":null,"download":{"downloading":false,"progress":100001}}"#.as_slice(),
            br#"{"v":1,"tunnelRunning":null,"tailscaleLoggedIn":null,"tailscaleRunning":null,"download":{"downloading":false}}"#.as_slice(),
            // Duplikat kunci, termasuk varian escape.
            br#"{"v":1,"v":1,"tunnelRunning":null,"tailscaleLoggedIn":null,"tailscaleRunning":null,"download":{"downloading":false,"progress":0}}"#.as_slice(),
            br#"{"v":1,"\u0076":1,"tunnelRunning":null,"tailscaleLoggedIn":null,"tailscaleRunning":null,"download":{"downloading":false,"progress":0}}"#.as_slice(),
            br#"{"v":1,"tunnelRunning":null,"tailscaleLoggedIn":null,"tailscaleRunning":null,"download":{"downloading":false,"downloading":true,"progress":0}}"#.as_slice(),
            // Bukan objek / rusak.
            br#"[]"#.as_slice(),
            br#"bukan-json"#.as_slice(),
        ] {
            assert!(parse_node_state(bad).is_none(), "{}", String::from_utf8_lossy(bad));
        }
    }
}
