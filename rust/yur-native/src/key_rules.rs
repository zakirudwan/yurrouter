//! R5 — inti murni `keyRules.js`: `validateRoutingRules` +
//! `mergeKeyRules` (irisan allow-list, min maxPower, key menang
//! skalar). DB/hash/gerbang bentuk input tetap JS (native.js).

use crate::js::js_trim;

pub const KEY_RULE_TIERS: [&str; 3] = ["light", "medium", "heavy"];
const COMPRESSION_MODES: [&str; 4] = ["off", "lite", "dedup", "trim"];
const CHAOS_MODES: [&str; 5] = ["off", "timeout", "error-500", "slow", "garbage"];

/// Aturan ternormalisasi; semua None = JS `null`.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct RoutingRules {
    pub allow_combos: Option<Vec<String>>,
    pub allow_models: Option<Vec<String>>,
    pub allow_tiers: Option<Vec<String>>,
    pub max_power: Option<f64>,
    pub default_tier: Option<String>,
    pub context_compression: Option<String>,
    pub chaos_mode: Option<String>,
}

impl RoutingRules {
    fn is_empty(&self) -> bool {
        self.allow_combos.is_none() && self.allow_models.is_none()
            && self.allow_tiers.is_none() && self.max_power.is_none()
            && self.default_tier.is_none() && self.context_compression.is_none()
            && self.chaos_mode.is_none()
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct ValidateResult {
    pub ok: bool,
    pub error: Option<String>,
    pub value: Option<RoutingRules>,
}

fn err(message: &str) -> ValidateResult {
    ValidateResult { ok: false, error: Some(message.to_owned()), value: None }
}

/// Daftar ter-trim + dedup urutan-pertama; None bila ada kosong.
fn clean_name_list(list: &[String]) -> Option<Vec<String>> {
    let mut out: Vec<String> = Vec::new();
    for entry in list {
        let trimmed = js_trim(entry);
        if trimmed.is_empty() {
            return None;
        }
        if !out.iter().any(|e| e == trimmed) {
            out.push(trimmed.to_owned());
        }
    }
    Some(out)
}

/// Validasi skema v1 atas field tergerbang wrapper JS; urutan
#[allow(clippy::too_many_arguments)]
pub fn validate_routing_rules(
    allow_combos: Option<&[String]>,
    allow_models: Option<&[String]>,
    allow_tiers: Option<&[String]>,
    max_power: Option<f64>,
    default_tier: Option<&str>,
    context_compression: Option<&str>,
    chaos_mode: Option<&str>,
) -> ValidateResult {
    let mut out = RoutingRules::default();
    for (field, list, slot) in [
        ("allowCombos", allow_combos, &mut out.allow_combos),
        ("allowModels", allow_models, &mut out.allow_models),
    ] {
        if let Some(list) = list {
            match clean_name_list(list) {
                Some(clean) => *slot = Some(clean),
                None => return err(&format!("{field} harus berupa daftar string")),
            }
        }
    }
    if let Some(tiers) = allow_tiers {
        if tiers.iter().any(|t| !KEY_RULE_TIERS.contains(&t.as_str())) {
            return err("allowTiers hanya boleh berisi light/medium/heavy");
        }
        let mut dedup: Vec<String> = Vec::new();
        for tier in tiers {
            if !dedup.contains(tier) {
                dedup.push(tier.clone());
            }
        }
        out.allow_tiers = Some(dedup);
    }
    if let Some(power) = max_power {
        if !power.is_finite() || power < 1.0 || power > 10.0 {
            return err("maxPower harus 1-10");
        }
        out.max_power = Some(power.floor());
    }
    for (value, allowed, message, slot) in [
        (default_tier, &KEY_RULE_TIERS[..], "defaultTier harus light/medium/heavy", &mut out.default_tier),
        (context_compression, &COMPRESSION_MODES[..], "contextCompression harus off/lite/dedup/trim", &mut out.context_compression),
        (chaos_mode, &CHAOS_MODES[..], "chaosMode harus off/timeout/error-500/slow/garbage", &mut out.chaos_mode),
    ] {
        if let Some(value) = value {
            if !allowed.contains(&value) {
                return err(message);
            }
            *slot = Some(value.to_owned());
        }
    }
    ValidateResult {
        ok: true,
        error: None,
        value: if out.is_empty() { None } else { Some(out) },
    }
}

/// Irisan case-insensitive; duplikat `a` dipertahankan, daftar
fn intersect_lists(a: Option<&[String]>, b: Option<&[String]>) -> Option<Vec<String>> {
    match (a, b) {
        (None, None) => None,
        (None, Some(b)) => Some(b.to_vec()),
        (Some(a), None) => Some(a.to_vec()),
        (Some(a), Some(b)) => {
            let lowered_b: Vec<String> = b.iter().map(|e| e.to_lowercase()).collect();
            Some(a.iter().filter(|e| lowered_b.contains(&e.to_lowercase())).cloned().collect())
        }
    }
}

/// Gabung templat + key; None bila keduanya kosong. maxPower
pub fn merge_key_rules(
    template: Option<&RoutingRules>,
    key: Option<&RoutingRules>,
) -> Option<RoutingRules> {
    if template.is_none() && key.is_none() {
        return None;
    }
    let empty = RoutingRules::default();
    let (t, k) = (template.unwrap_or(&empty), key.unwrap_or(&empty));
    let powers: Vec<f64> = [t.max_power, k.max_power].into_iter().flatten().collect();
    let out = RoutingRules {
        allow_combos: intersect_lists(t.allow_combos.as_deref(), k.allow_combos.as_deref()),
        allow_models: intersect_lists(t.allow_models.as_deref(), k.allow_models.as_deref()),
        allow_tiers: intersect_lists(t.allow_tiers.as_deref(), k.allow_tiers.as_deref()),
        max_power: if powers.is_empty() {
            None
        } else {
            Some(powers.into_iter().fold(f64::INFINITY, |acc, p| {
                if acc.is_nan() || p.is_nan() { f64::NAN } else { acc.min(p) }
            }))
        },
        default_tier: k.default_tier.clone().or_else(|| t.default_tier.clone()),
        context_compression: k.context_compression.clone().or_else(|| t.context_compression.clone()),
        chaos_mode: k.chaos_mode.clone().or_else(|| t.chaos_mode.clone()),
    };
    if out.is_empty() { None } else { Some(out) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use validate_routing_rules as validate;

    fn strings(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn validate_normalizes_and_dedups() {
        let r = validate(
            Some(&strings(&[" Main ", "Main", "cadangan"])),
            None,
            Some(&strings(&["light", "light", "heavy"])),
            Some(7.9),
            Some("medium"),
            Some("lite"),
            Some("slow"),
        );
        assert!(r.ok);
        let v = r.value.unwrap();
        assert_eq!(v.allow_combos, Some(strings(&["Main", "cadangan"])));
        assert_eq!(v.allow_tiers, Some(strings(&["light", "heavy"])));
        assert_eq!(v.max_power, Some(7.0));
        assert_eq!(v.default_tier.as_deref(), Some("medium"));
        assert_eq!(v.context_compression.as_deref(), Some("lite"));
        assert_eq!(v.chaos_mode.as_deref(), Some("slow"));
        // Semua absen -> ok value null; daftar kosong tetap ada.
        let r = validate(None, None, None, None, None, None, None);
        assert!(r.ok && r.value.is_none());
        let r = validate(Some(&[]), None, None, None, None, None, None);
        assert_eq!(r.value.unwrap().allow_combos, Some(vec![]));
    }

    #[test]
    fn validate_errors_exact() {
        let cases: Vec<(ValidateResult, &str)> = vec![
            (validate(Some(&strings(&["ok", "  "])), None, None, None, None, None, None),
             "allowCombos harus berupa daftar string"),
            (validate(None, None, Some(&strings(&["ultra"])), None, None, None, None),
             "allowTiers hanya boleh berisi light/medium/heavy"),
            (validate(None, None, None, Some(0.0), None, None, None), "maxPower harus 1-10"),
            (validate(None, None, None, Some(10.5), None, None, None), "maxPower harus 1-10"),
            (validate(None, None, None, Some(f64::NAN), None, None, None), "maxPower harus 1-10"),
            (validate(None, None, None, None, Some("ultra"), None, None),
             "defaultTier harus light/medium/heavy"),
            (validate(None, None, None, None, None, Some("zip"), None),
             "contextCompression harus off/lite/dedup/trim"),
            (validate(None, None, None, None, None, None, Some("hapus-data")),
             "chaosMode harus off/timeout/error-500/slow/garbage"),
        ];
        for (r, message) in cases {
            assert!(!r.ok && r.value.is_none());
            assert_eq!(r.error.as_deref(), Some(message));
        }
        for p in [1.0, 10.0] {
            let r = validate(None, None, None, Some(p), None, None, None);
            assert_eq!(r.value.unwrap().max_power, Some(p));
        }
    }

    #[test]
    fn merge_intersects_and_key_wins() {
        let template = RoutingRules {
            allow_combos: Some(strings(&["Main", "Cadangan", "main"])),
            allow_tiers: Some(strings(&["light", "medium", "heavy"])),
            max_power: Some(8.0),
            default_tier: Some("light".into()),
            chaos_mode: Some("timeout".into()),
            ..Default::default()
        };
        let key = RoutingRules {
            allow_combos: Some(strings(&["MAIN", "lain"])),
            allow_tiers: Some(strings(&["medium"])),
            max_power: Some(5.0),
            chaos_mode: Some("slow".into()),
            ..Default::default()
        };
        let m = merge_key_rules(Some(&template), Some(&key)).unwrap();
        assert_eq!(m.allow_combos, Some(strings(&["Main", "main"])));
        assert_eq!(m.allow_tiers, Some(strings(&["medium"])));
        assert_eq!(m.max_power, Some(5.0));
        assert_eq!(m.default_tier.as_deref(), Some("light"));
        assert_eq!(m.chaos_mode.as_deref(), Some("slow"));
    }

    #[test]
    fn merge_edges() {
        assert_eq!(merge_key_rules(None, None), None);
        let empty = RoutingRules::default();
        assert_eq!(merge_key_rules(Some(&empty), Some(&empty)), None);
        let only = RoutingRules {
            allow_models: Some(vec![]),
            max_power: Some(f64::NAN),
            ..Default::default()
        };
        let m = merge_key_rules(Some(&only), None).unwrap();
        assert_eq!(m.allow_models, Some(vec![]));
        assert!(m.max_power.unwrap().is_nan());
        let a = RoutingRules { allow_combos: Some(strings(&["Main"])), ..Default::default() };
        let b = RoutingRules { allow_combos: Some(vec![]), ..Default::default() };
        assert_eq!(merge_key_rules(Some(&a), Some(&b)).unwrap().allow_combos, Some(vec![]));
    }
}
