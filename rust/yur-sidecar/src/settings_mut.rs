//! Batch mutasi API Rust #2+#3 (docs/rust-settings-patch-spec.md,
//! docs/rust-settings-flags-combo-spec.md): fungsi murni
//! klasifikasi body PATCH /api/settings allowlist aman +
//! keputusan merge cermin route settings +
//! settingsRepo.updateSettings. I/O (body, auth, transaksi,
//! fallback, notify) di main.rs dan yur_db::settings_writer.

use serde_json::{json, Map, Value};
use yur_db::settings_writer::{SettingsDecision, SettingsRaw};

/// Allowlist kunci skalar tanpa cabang route/efek samping
/// route. Cermin SETTINGS_PATCH_SAFE_FIELDS di
/// src/lib/yur/settingsInvalidate.js; golden memverifikasi
/// tiap kunci hidup lawan sidecar.
pub const BOOL_FIELDS: &[&str] = &[
    "rtkEnabled",
    "headroomEnabled",
    "headroomCompressUserMessages",
    "cavemanEnabled",
    "ponytailEnabled",
    "customPromptEnabled",
    "reaAllowEnabled",
    "pxpipeEnabled",
    "pxpipeAutoInstall",
    "enableObservability",
];
pub const STRING_FIELDS: &[&str] = &[
    "headroomUrl",
    "cavemanLevel",
    "ponytailLevel",
    "customPrompt",
];
pub const INT_FIELDS: &[&str] = &[
    "headroomTimeoutMs",
    "pxpipeMinChars",
    "pxpipeTimeoutMs",
    "observabilityMaxRecords",
    "observabilityBatchSize",
    "observabilityFlushIntervalMs",
    "observabilityMaxJsonSize",
];

const MAX_SAFE_INT: i64 = 9_007_199_254_740_991;

/// Batch #3: strategi combo dikenal (legacy chat handler +
/// registry strategies.js). Di luar enum = fallback Node
/// (JS menyimpan string apa pun; Rust tidak meniru longgar).
pub const COMBO_STRATEGIES: &[&str] = &[
    "fallback",
    "round-robin",
    "smart",
    "fusion",
    "p2c",
    "least-used",
    "cost-optimized",
    "reset-aware",
    "expiry-first",
    "headroom",
    "quota-weighted",
    "quota-share",
];
/// Batch #3: strategi rotasi akun dikenal (UI profil/auth.js).
pub const FALLBACK_STRATEGIES: &[&str] = &["fill-first", "round-robin", "least-used"];
/// Batch #3: batas sticky aman (UI maks 100/10).
const STICKY_LIMIT_FIELDS: &[&str] = &["comboStickyRoundRobinLimit", "stickyRoundRobinLimit"];

#[derive(Debug, Clone, PartialEq)]
pub struct PatchFields {
    /// Pasangan kunci-nilai urutan body apa adanya.
    pub updates: Vec<(String, Value)>,
    /// Object.keys(body) JS untuk audit settings.updated.
    pub fields: Vec<String>,
}

pub enum BodyShape {
    /// Bentuk di luar allowlist/cermin: Node yang menjawab
    /// persis JS (termasuk JSON rusak = pesan SyntaxError V8).
    Fallback,
    Fields(PatchFields),
}

/// Klasifikasi body PATCH. Hanya objek polos berkunci allowlist
/// bertipe ketat yang ditangani Rust; sisanya fallback sebelum
/// tulis (password/OIDC/webhook/featureFlags/proxy/combo/dll
/// tetap Node utuh).
pub fn body_shape(bytes: &[u8]) -> BodyShape {
    // Escape surrogate: semantik parse JS (lone surrogate)
    // vs serde beda -> Node. Nesting dalam juga Node.
    if crate::combos_mut::has_surrogate_escape(bytes)
        || crate::combos_mut::json_depth_bytes(bytes) > 100
    {
        return BodyShape::Fallback;
    }
    let Ok(value) = serde_json::from_slice::<Value>(bytes) else {
        return BodyShape::Fallback;
    };
    let Some(obj) = value.as_object() else {
        return BodyShape::Fallback;
    };
    let mut updates = Vec::with_capacity(obj.len());
    for (key, val) in obj {
        let typed_ok = if BOOL_FIELDS.contains(&key.as_str()) {
            val.is_boolean()
        } else if STRING_FIELDS.contains(&key.as_str()) {
            val.is_string()
        } else if INT_FIELDS.contains(&key.as_str()) {
            val.as_i64()
                .is_some_and(|i| i.unsigned_abs() <= MAX_SAFE_INT as u64)
        } else if key == "featureFlags" {
            // Objek polos, flag dikenal saja, boolean saja.
            // JS membuang sisanya diam-diam; Rust fallback.
            val.as_object().is_some_and(|flags| {
                flags.iter().all(|(name, v)| {
                    crate::api::FEATURE_FLAGS.contains(&name.as_str()) && v.is_boolean()
                })
            })
        } else if key == "comboStrategy" {
            val.as_str().is_some_and(|s| COMBO_STRATEGIES.contains(&s))
        } else if key == "fallbackStrategy" {
            val.as_str()
                .is_some_and(|s| FALLBACK_STRATEGIES.contains(&s))
        } else if STICKY_LIMIT_FIELDS.contains(&key.as_str()) {
            val.as_i64().is_some_and(|i| (1..=100).contains(&i))
        } else {
            false
        };
        if !typed_ok {
            return BodyShape::Fallback;
        }
        updates.push((key.clone(), val.clone()));
    }
    let fields: Vec<String> = updates.iter().map(|(k, _)| k.clone()).collect();
    BodyShape::Fields(PatchFields { updates, fields })
}

/// Efek samping Node sesudah COMMIT: refresh cache flag
/// lapis-settings + audit settings.updated (fields urutan
/// kunci body, kosong = refresh saja tanpa audit).
#[derive(Debug, Clone, PartialEq)]
pub struct Invalidation {
    pub fields: Vec<String>,
}

impl Invalidation {
    /// Payload v1 endpoint internal Node.
    pub fn payload(&self, event_id: &str) -> Value {
        json!({
            "v": 1,
            "eventId": event_id,
            "type": "settings.updated",
            "fields": self.fields,
        })
    }
}

/// Mode OIDC-saja tersimpan (validateOidcSettingsPatch selalu
/// jalan di JS walau body tidak menyentuh OIDC; config belum
/// lengkap/issuer rusak = 400 yang tidak dicerminkan):
/// keadaan ini fallback Node sebelum tulis. Semantik `??` JS:
/// authMode null/absen = "password", ssoType null/absen =
/// "saml" bila authMode "saml" selain itu "oidc".
fn oidc_only_mode(merged: &Value) -> bool {
    let auth_mode = match merged.get("authMode") {
        None | Some(Value::Null) => json!("password"),
        Some(v) => v.clone(),
    };
    let sso_type = match merged.get("ssoType") {
        None | Some(Value::Null) => {
            if auth_mode == json!("saml") {
                json!("saml")
            } else {
                json!("oidc")
            }
        }
        Some(v) => v.clone(),
    };
    auth_mode == json!("oidc") || (auth_mode == json!("sso") && sso_type == json!("oidc"))
}

/// Keputusan PATCH atas raw di dalam transaksi: merge
/// {...current, ...updates} atas raw (bukan defaults), respons
/// decorateFeatureFlags(safeSettings) bentuk PATCH.
/// Fallback = rollback, Node yang menjawab.
pub fn decide_patch(
    raw: SettingsRaw,
    body: &PatchFields,
    headroom_url: &str,
    env: &dyn Fn(&str) -> Option<String>,
) -> (SettingsDecision, Option<Invalidation>) {
    let current = match raw {
        SettingsRaw::Missing => Map::new(),
        SettingsRaw::NonText => return (SettingsDecision::Fallback, None),
        SettingsRaw::Text(text) => {
            if crate::combos_mut::has_surrogate_escape(text.as_bytes())
                || crate::combos_mut::json_depth_bytes(text.as_bytes()) > 100
            {
                return (SettingsDecision::Fallback, None);
            }
            match serde_json::from_str::<Value>(&text) {
                // parseJson(row.data, {}): JSON rusak = {}.
                Err(_) => Map::new(),
                Ok(Value::Object(map)) => map,
                // Spread JS atas array/string/angka tidak
                // dicerminkan diam-diam.
                Ok(_) => return (SettingsDecision::Fallback, None),
            }
        }
    };
    // OIDC-saja tersimpan dinilai dari merged defaults persis
    // getSettings() JS sebelum updateSettings.
    let merged_before = crate::api::merge_settings(&Value::Object(current.clone()), headroom_url);
    if oidc_only_mode(&merged_before) {
        return (SettingsDecision::Fallback, None);
    }
    let mut next = current;
    for (key, val) in &body.updates {
        if key == "featureFlags" {
            // Persis route JS sebelum updateSettings:
            // normalizeFeatureFlags (urutan FEATURE_FLAGS)
            // lalu flag terkunci env dihapus dari yang
            // disimpan, supaya tidak hidup lagi saat env
            // dicabut.
            let mut normalized = crate::api::normalize_feature_flags(Some(val));
            if let Some(flags) = normalized.as_object_mut() {
                flags.retain(|name, _| crate::api::flag_env_override(name, env).is_none());
            }
            next.insert(key.clone(), normalized);
        } else if key == "pxpipeTimeoutMs" {
            // Jalur simpan Rust tidak melewati clamp JS
            // (updateSettings): 1000–120000, invalid = 15000.
            next.insert(key.clone(), crate::api::clamp_pxpipe_timeout_ms(val));
        } else {
            next.insert(key.clone(), val.clone());
        }
    }
    // Urutan kunci stringify JS (kunci integer duluan, rekursif).
    let next = crate::api::js_ordered(&Value::Object(next));
    let merged = crate::api::merge_settings(&next, headroom_url);
    let Some(response) = crate::api::settings_patch_response(&merged, env) else {
        // Bentuk respons tak tercerminkan (alertTargets aneh):
        // belum ada tulis, Node yang menjawab.
        return (SettingsDecision::Fallback, None);
    };
    (
        SettingsDecision::Write {
            next_json: next.to_string(),
            status: 200,
            body: response,
        },
        Some(Invalidation {
            fields: body.fields.clone(),
        }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fields(json_text: &str) -> PatchFields {
        match body_shape(json_text.as_bytes()) {
            BodyShape::Fields(f) => f,
            _ => panic!("harus Fields: {json_text}"),
        }
    }

    fn no_env(_: &str) -> Option<String> {
        None
    }

    #[test]
    fn body_shape_allowlist_ketat() {
        assert!(matches!(
            body_shape(
                b"{\"rtkEnabled\":false,\"customPrompt\":\"halo \xc3\xa9\",\"pxpipeMinChars\":100}"
            ),
            BodyShape::Fields(_)
        ));
        assert!(matches!(body_shape(b"{}"), BodyShape::Fields(_)));
        // Di luar allowlist / salah tipe / bukan objek / rusak.
        for bad in [
            "{\"password\":\"x\"}",
            "{\"newPassword\":\"x\"}",
            "{\"requireLogin\":false}",
            "{\"comboStrategies\":{}}",
            "{\"comboStrategy\":\"rr\"}",
            "{\"comboStrategy\":\"smart-ladder\"}",
            "{\"comboStrategy\":123}",
            "{\"fallbackStrategy\":\"acak\"}",
            "{\"featureFlags\":null}",
            "{\"featureFlags\":[]}",
            "{\"featureFlags\":\"rtk\"}",
            "{\"featureFlags\":{\"bogus\":true}}",
            "{\"featureFlags\":{\"rtk\":\"yes\"}}",
            "{\"featureFlags\":{\"__proto__\":true}}",
            "{\"comboStickyRoundRobinLimit\":0}",
            "{\"comboStickyRoundRobinLimit\":101}",
            "{\"stickyRoundRobinLimit\":-1}",
            "{\"stickyRoundRobinLimit\":1.5}",
            "{\"stickyRoundRobinLimit\":\"3\"}",
            "{\"outboundProxyUrl\":\"http://x\"}",
            "{\"webhookUrl\":\"http://x\"}",
            "{\"takDikenal\":1}",
            "{\"__proto__\":{}}",
            "{\"rtkEnabled\":\"yes\"}",
            "{\"rtkEnabled\":null}",
            "{\"customPrompt\":123}",
            "{\"cavemanLevel\":null}",
            "{\"pxpipeMinChars\":1.5}",
            "{\"pxpipeMinChars\":9007199254740993}",
            "[1]",
            "\"teks\"",
            "{rusak",
            "",
            "{\"customPrompt\":\"\\ud800\"}",
        ] {
            assert!(
                matches!(body_shape(bad.as_bytes()), BodyShape::Fallback),
                "harus fallback: {bad}"
            );
        }
        // Urutan fields = urutan kunci body.
        let f = fields("{\"pxpipeEnabled\":true,\"rtkEnabled\":false}");
        assert_eq!(f.fields, ["pxpipeEnabled", "rtkEnabled"]);
    }

    #[test]
    fn body_shape_flags_combo_batch3() {
        // Semua enum + batas sticky + featureFlags sah.
        for s in COMBO_STRATEGIES {
            assert!(matches!(
                body_shape(format!("{{\"comboStrategy\":\"{s}\"}}").as_bytes()),
                BodyShape::Fields(_)
            ));
        }
        for s in FALLBACK_STRATEGIES {
            assert!(matches!(
                body_shape(format!("{{\"fallbackStrategy\":\"{s}\"}}").as_bytes()),
                BodyShape::Fields(_)
            ));
        }
        for ok in [
            "{\"featureFlags\":{}}",
            "{\"featureFlags\":{\"rtk\":true,\"mitm\":false}}",
            "{\"comboStickyRoundRobinLimit\":1}",
            "{\"comboStickyRoundRobinLimit\":100}",
            "{\"stickyRoundRobinLimit\":100}",
            "{\"featureFlags\":{\"persona\":true},\"comboStrategy\":\"smart\",\"rtkEnabled\":true}",
        ] {
            assert!(
                matches!(body_shape(ok.as_bytes()), BodyShape::Fields(_)),
                "harus Fields: {ok}"
            );
        }
    }

    #[test]
    fn decide_feature_flags_normalisasi_env_locked() {
        // Env: persona terkunci 0, mitm terkunci 1 lewat
        // NEXT_PUBLIC (menang atas YUR_FEATURE_MITM=0),
        // rtk env tak dikenal = tidak terkunci.
        let env = |k: &str| match k {
            "YUR_FEATURE_PERSONA" => Some("0".to_string()),
            "NEXT_PUBLIC_YUR_FEATURE_MITM" => Some("1".to_string()),
            "YUR_FEATURE_MITM" => Some("0".to_string()),
            "YUR_FEATURE_RTK" => Some("mungkin".to_string()),
            _ => None,
        };
        let (decision, inv) = decide_patch(
            SettingsRaw::Text("{\"featureFlags\":{\"tray\":true}}".into()),
            &fields(
                "{\"comboStrategy\":\"round-robin\",\"featureFlags\":{\"svelteDashboard\":true,\"persona\":true,\"mitm\":false,\"rtk\":true},\"comboStickyRoundRobinLimit\":3}",
            ),
            "h",
            &env,
        );
        let SettingsDecision::Write {
            next_json, body, ..
        } = decision
        else {
            panic!("harus Write");
        };
        // Tersimpan: ganti-total, urutan FEATURE_FLAGS
        // (rtk sebelum svelteDashboard), env-locked hilang.
        assert_eq!(
            next_json,
            "{\"featureFlags\":{\"rtk\":true,\"svelteDashboard\":true},\"comboStrategy\":\"round-robin\",\"comboStickyRoundRobinLimit\":3}"
        );
        // Respons: featureFlags sama, env map + effective
        // env menang (persona false, mitm true).
        assert_eq!(
            body.get("featureFlags"),
            Some(&json!({"rtk": true, "svelteDashboard": true}))
        );
        assert_eq!(
            body.get("featureFlagEnv"),
            Some(&json!({"mitm": true, "persona": false}))
        );
        assert_eq!(body["featureFlagsEffective"]["persona"], json!(false));
        assert_eq!(body["featureFlagsEffective"]["mitm"], json!(true));
        assert_eq!(body["featureFlagsEffective"]["rtk"], json!(true));
        assert_eq!(body["featureFlagsEffective"]["tray"], json!(false));
        // Fields audit/efek urutan body apa adanya.
        assert_eq!(
            inv.expect("invalidasi").fields,
            [
                "comboStrategy",
                "featureFlags",
                "comboStickyRoundRobinLimit"
            ]
        );
        // featureFlags {} mengosongkan tersimpan.
        let (decision, _) = decide_patch(
            SettingsRaw::Text("{\"featureFlags\":{\"rtk\":true}}".into()),
            &fields("{\"featureFlags\":{}}"),
            "h",
            &no_env,
        );
        let SettingsDecision::Write { next_json, .. } = decision else {
            panic!("harus Write");
        };
        assert_eq!(next_json, "{\"featureFlags\":{}}");
    }

    #[test]
    fn decide_pxpipe_timeout_clamp_1000_120000() {
        // Jalur simpan Rust tidak boleh melewati clamp JS:
        // 500->1000, 999999->120000, <=0->15000 (default),
        // nilai sah lolos apa adanya. Respons ikut ter-clamp.
        for (input, want) in [
            (500, 1000),
            (999999, 120000),
            (0, 15000),
            (-5, 15000),
            (15000, 15000),
        ] {
            let (decision, _) = decide_patch(
                SettingsRaw::Missing,
                &fields(&format!("{{\"pxpipeTimeoutMs\":{input}}}")),
                "h",
                &no_env,
            );
            let SettingsDecision::Write {
                next_json, body, ..
            } = decision
            else {
                panic!("harus Write untuk {input}");
            };
            assert_eq!(
                next_json,
                format!("{{\"pxpipeTimeoutMs\":{want}}}"),
                "simpan {input}"
            );
            assert_eq!(
                body.get("pxpipeTimeoutMs"),
                Some(&json!(want)),
                "respons {input}"
            );
        }
        // Jalur baca: nilai lama di DB di luar rentang ter-clamp di merge.
        let merged = crate::api::merge_settings(&json!({"pxpipeTimeoutMs": 999999}), "h");
        assert_eq!(merged.get("pxpipeTimeoutMs"), Some(&json!(120000)));
        let merged = crate::api::merge_settings(&json!({"pxpipeTimeoutMs": "x"}), "h");
        assert_eq!(merged.get("pxpipeTimeoutMs"), Some(&json!(15000)));
    }

    #[test]
    fn decide_merge_raw_dan_respons_patch() {
        let raw = SettingsRaw::Text(
            "{\"password\":\"hash\",\"asing\":7,\"rtkEnabled\":true,\"oidcClientSecret\":\"s\"}"
                .into(),
        );
        let (decision, inv) = decide_patch(
            raw,
            &fields("{\"rtkEnabled\":false,\"cavemanLevel\":\"ultra\"}"),
            "http://localhost:8787",
            &no_env,
        );
        let SettingsDecision::Write {
            next_json,
            status,
            body,
        } = decision
        else {
            panic!("harus Write");
        };
        assert_eq!(status, 200);
        // Raw dipertahankan (password/asing), update menang,
        // kunci baru di ekor urutan sisip.
        assert_eq!(
            next_json,
            "{\"password\":\"hash\",\"asing\":7,\"rtkEnabled\":false,\"oidcClientSecret\":\"s\",\"cavemanLevel\":\"ultra\"}"
        );
        // Respons PATCH: secret tidak keluar, tanpa kunci GET.
        assert_eq!(body.get("rtkEnabled"), Some(&json!(false)));
        assert_eq!(body.get("asing"), Some(&json!(7)));
        assert!(body.get("password").is_none());
        assert!(body.get("oidcClientSecret").is_none());
        assert!(body.get("hasPassword").is_none());
        assert!(body.get("enableTranslator").is_none());
        assert!(body.get("featureFlagsEffective").is_some());
        assert_eq!(
            inv.expect("invalidasi").payload("evt-1"),
            json!({"v": 1, "eventId": "evt-1", "type": "settings.updated",
                   "fields": ["rtkEnabled", "cavemanLevel"]})
        );
    }

    #[test]
    fn decide_fallback_oidc_saja_raw_aneh() {
        let body = fields("{\"rtkEnabled\":false}");
        for raw in [
            // OIDC-saja tersimpan (JS bisa 400): Node.
            SettingsRaw::Text("{\"authMode\":\"oidc\"}".into()),
            SettingsRaw::Text("{\"authMode\":\"sso\",\"ssoType\":\"oidc\"}".into()),
            SettingsRaw::Text("{\"authMode\":\"sso\"}".into()),
            // Raw valid bukan objek / bukan TEXT.
            SettingsRaw::Text("[1,2]".into()),
            SettingsRaw::Text("\"teks\"".into()),
            SettingsRaw::NonText,
            // alertTargets aneh: respons tak tercerminkan.
            SettingsRaw::Text("{\"alertTargets\":[\"x\"]}".into()),
        ] {
            assert!(matches!(
                decide_patch(raw, &body, "h", &no_env).0,
                SettingsDecision::Fallback
            ));
        }
        // authMode null = password (?? JS): bukan OIDC-saja.
        assert!(matches!(
            decide_patch(
                SettingsRaw::Text("{\"authMode\":null,\"ssoType\":null}".into()),
                &body,
                "h",
                &no_env
            )
            .0,
            SettingsDecision::Write { .. }
        ));
        // Raw rusak = {} persis parseJson; baris hilang sama.
        for raw in [SettingsRaw::Text("{rusak".into()), SettingsRaw::Missing] {
            let (decision, _) = decide_patch(raw, &body, "h", &no_env);
            let SettingsDecision::Write { next_json, .. } = decision else {
                panic!("harus Write");
            };
            assert_eq!(next_json, "{\"rtkEnabled\":false}");
        }
        // Body kosong: tulis + invalidasi fields kosong.
        let (decision, inv) = decide_patch(
            SettingsRaw::Text("{\"a\":1}".into()),
            &fields("{}"),
            "h",
            &no_env,
        );
        assert!(matches!(decision, SettingsDecision::Write { .. }));
        assert_eq!(inv.expect("invalidasi").fields.len(), 0);
    }
}
