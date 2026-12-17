//! Golden differential: baca cases.json (dibuat scripts/golden-diff.mjs
//! yang juga membuat DB fixture lewat node:sqlite (penulis Node asli)
//! dan menandatangani JWT HS256 lewat node:crypto), cetak keputusan
//! Rust per kasus. Script JS membandingkan dengan keputusan JS-nya.

use std::collections::HashSet;
use std::path::Path;
use yur_db::{hash_api_key, verify_session_token, YurDb};

fn main() {
    let cases_path = std::env::args().nth(1).expect("usage: golden <cases.json>");
    let raw = std::fs::read_to_string(&cases_path).expect("read cases");
    let cases: serde_json::Value = serde_json::from_str(&raw).expect("parse cases");
    let db = YurDb::open_readonly(Path::new(cases["db"].as_str().unwrap())).unwrap();
    let report = db.schema_report().unwrap();
    println!(
        "schema journal={} version={:?} compatible={}",
        report.journal_mode,
        report.schema_version,
        report.compatible()
    );
    for key in cases["keys"].as_array().unwrap() {
        let key = key.as_str().unwrap();
        let rec = db.lookup_api_key(key).unwrap();
        println!(
            "key {} hash={} validate={} lookup={}",
            if key.is_empty() { "<empty>" } else { key },
            hash_api_key(key),
            db.validate_api_key(key).unwrap(),
            match &rec {
                Some(r) => format!("{}:mig={}:active={}", r.id, r.needs_migration, r.is_active),
                None => "none".to_string(),
            }
        );
        let h16 = &hash_api_key(key)[..16];
        println!(
            "hash16 {} -> {}",
            h16,
            db.find_api_key_by_hash16(h16)
                .unwrap()
                .map(|r| r.id)
                .unwrap_or_else(|| "none".into())
        );
    }
    let secret = cases["secret"].as_str().unwrap().as_bytes();
    let now = cases["now"].as_i64().unwrap();
    let (sv, revoked) = db.session_state().unwrap();
    println!("session_state sv={sv} revoked={}", revoked.len());
    let revoked_set: HashSet<String> = revoked;
    for (name, token) in cases["tokens"].as_object().unwrap() {
        println!(
            "token {name} valid={}",
            verify_session_token(token.as_str().unwrap(), secret, now, sv, &revoked_set)
        );
    }
}
