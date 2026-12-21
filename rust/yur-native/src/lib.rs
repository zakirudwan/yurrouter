//! YurRouter native addon — R0 hello (Fase 4) + R1 hitung token &
//! sidik tokenizer Scan (2 Des 2026) + R4 matematika freeScore &
//! inti drift latensi (3 Des 2026, free_score.rs/latency.rs).
//!
//! End state: **bindings**. Caller JS tetap mengimpor lewat
//! `src/lib/yur/native.js`, yang memutuskan addon dipakai atau
//! fallback JS identik — crate ini tidak pernah wajib ada.
//!
//! R2 (2 Des 2026) menambah, urutan prioritas yang sama:
//! hash kunci cache exact-match (cache.rs), persentil + p95 bucket
//! (stats.rs), encode GCF + inti RTK (gcf.rs, rtk.rs), dan sort
//! batch katalog free-pool (catalog.rs). Korpus diff-nya di
//! tests/unit/native-r2.test.js.
//!
//! R1 mem-port unit murni pertama mengikuti rust-anything
//! (record perilaku asli → port → diff korpus JS vs Rust → bench):
//! - `estimateTokens(chars)` — heuristik ~4 karakter/token yang sama
//!   dengan `smartRouting.estimateTokens` /
//!   `contextCompression.estimateTokens`.
//! - `familyOfClaim(claimed)` + `tokenizerFingerprint(delta, claimed)`
//!   — inti murni sidik tokenizer `scan.js` (`scoreTokenizer`):
//!   keluarga dari kata kunci, tabel referensi delta terukur, dan
//!   toleransi. String evidence tetap dibangun di JS; yang di-port
//!   hanya keputusannya, supaya hasil identik kata per kata.
//!
//! Perilaku asli dipertahankan apa adanya, termasuk tepinya:
//! urutan pemeriksaan keluarga (claude sebelum gpt, dst.), delta
//! NaN yang jatuh ke "fail", dan `Math.round` JS (bukan `round`
//! Rust yang membulatkan -2.5 ke -3).

use napi_derive::napi;

pub mod cache;
pub mod chat_script;
pub mod config_fallback;
pub mod catalog;
pub mod compress;
pub mod fairshare;
pub mod free_score;
pub mod gamification_xp;
pub mod gcf;
pub mod js;
pub mod key_rules;
pub mod ladder;
pub mod latency;
pub mod likelihood;
pub mod pii;
pub mod rtk;
pub mod sse;
pub mod stats;
pub mod system_inject;
pub mod translator;
pub mod usage;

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

// ─── R1: hitung token ────────────────────────────────────────────────────

/// `Math.max(1, Math.ceil(chars / 4))` persis seperti JS.
///
/// Normalisasi `(chars || 0)` ada di wrapper JS (`native.js`), sama
/// seperti pemanggil aslinya; di sini `chars` sudah angka. NaN tetap
/// NaN seperti `Math.max(1, NaN)` — `f64::max` Rust akan membuang
/// NaN dan mengembalikan 1, jadi NaN diteruskan eksplisit.
pub fn estimate_tokens_value(chars: f64) -> f64 {
    let ceil = (chars / 4.0).ceil();
    if ceil.is_nan() {
        ceil
    } else {
        ceil.max(1.0)
    }
}

#[napi]
pub fn estimate_tokens(chars: f64) -> f64 {
    estimate_tokens_value(chars)
}

// ─── R1: sidik tokenizer ─────────────────────────────────────────────────

/// Keluarga model -> kata kunci identitas, urutan pemeriksaan sama
/// persis dengan `FAMILY_KEYWORDS` di `native.js` (asalnya `FAMILIES`
/// di `scan.js`). Urutan menentukan hasil bila klaim menyebut dua
/// keluarga: yang lebih dulu di daftar yang menang.
pub const FAMILIES: &[(&str, &[&str])] = &[
    ("claude", &["claude", "anthropic"]),
    ("gpt", &["gpt", "openai", "chatgpt"]),
    ("gemini", &["gemini", "google"]),
    ("deepseek", &["deepseek"]),
    ("llama", &["llama", "meta ai"]),
    ("qwen", &["qwen", "alibaba"]),
    ("kimi", &["kimi", "moonshot"]),
    ("mistral", &["mistral"]),
    ("grok", &["grok", "xai"]),
];

/// Keluarga yang diklaim dari id/nama model (None bila tak dikenali).
/// `claimed` sudah dinormalisasi wrapper JS (`String(claimed || "")`);
/// lowercase Unicode di sini meniru `toLowerCase()` JS untuk kata
/// kunci ASCII di atas (termasuk tanda Kelvin U+212A -> "k").
pub fn family_of_claim_str(claimed: &str) -> Option<&'static str> {
    let s = claimed.to_lowercase();
    for (family, keywords) in FAMILIES {
        if keywords.iter().any(|k| s.contains(k)) {
            return Some(family);
        }
    }
    None
}

#[napi]
pub fn family_of_claim(claimed: String) -> Option<String> {
    family_of_claim_str(&claimed).map(str::to_owned)
}

/// Referensi delta prompt_tokens (probe B - A) per keluarga, diukur
/// langsung (lihat provenance di `TOKENIZER_REFERENCE`, native.js).
/// Keluarga yang belum terukur = None: tes jadi "inconclusive",
/// bukan gagal.
pub fn tokenizer_reference(family: &str) -> Option<f64> {
    match family {
        "gemini" => Some(19.0),
        "llama" => Some(38.0),
        _ => None,
    }
}

/// `Math.round` JS: setengah selalu ke atas (-2.5 -> -2), beda dari
/// `f64::round` Rust (-2.5 -> -3).
fn js_math_round(x: f64) -> f64 {
    (x + 0.5).floor()
}

/// Keputusan sidik tokenizer — bentuk yang sama persis dengan objek
/// fallback JS di `native.js` (urutan field ikut dipertahankan).
#[napi(object)]
#[derive(Debug, Clone, PartialEq)]
pub struct TokenizerFingerprint {
    pub family: Option<String>,
    pub reference: Option<f64>,
    pub tolerance: Option<f64>,
    pub diff: Option<f64>,
    pub result: String,
}

/// Inti murni `scoreTokenizer` di `scan.js`: delta terukur vs
/// referensi keluarga yang diklaim. `delta` sudah dikoersi angka
/// oleh wrapper JS (`Number(delta)`, sama dengan koersi pengurangan
/// di kode asli); delta NaN menghasilkan diff NaN dan "fail",
/// persis seperti aslinya.
pub fn tokenizer_fingerprint_value(delta: f64, claimed: &str) -> TokenizerFingerprint {
    let family = family_of_claim_str(claimed);
    let reference = family.and_then(tokenizer_reference);
    let Some(reference) = reference else {
        return TokenizerFingerprint {
            family: family.map(str::to_owned),
            reference: None,
            tolerance: None,
            diff: None,
            result: "inconclusive".to_owned(),
        };
    };
    let tolerance = js_math_round(reference.abs() * 0.2).max(3.0);
    let diff = (delta - reference).abs();
    TokenizerFingerprint {
        family: family.map(str::to_owned),
        reference: Some(reference),
        tolerance: Some(tolerance),
        diff: Some(diff),
        result: if diff <= tolerance { "pass" } else { "fail" }.to_owned(),
    }
}

#[napi]
pub fn tokenizer_fingerprint(delta: f64, claimed: String) -> TokenizerFingerprint {
    tokenizer_fingerprint_value(delta, &claimed)
}


// ─── R2: hash cache, persentil, GCF/RTK, katalog ─────────────────────────
// Wrapper napi tipis; logika murni di modulnya masing-masing supaya
// `cargo test` mengujinya tanpa Node. Normalisasi koersi JS ada di
// wrapper `src/lib/yur/native.js`, sama pola R1.

#[napi]
pub fn sha256_hex(text: String) -> String {
    cache::sha256_hex(&text)
}

#[napi]
pub fn response_cache_key(tenant: String, model: String, stable_json: String) -> String {
    cache::response_cache_key(&tenant, &model, &stable_json)
}

/// None = undefined di JS (p NaN pada daftar tidak kosong).
#[napi]
pub fn percentile(values: Vec<f64>, p: f64) -> Option<f64> {
    stats::percentile(&values, p)
}

#[napi]
pub fn estimate_p95_from_buckets(counts: Vec<f64>, latency_count: f64) -> Option<f64> {
    let mut arr = [0.0f64; 6];
    for (slot, value) in arr.iter_mut().zip(counts.iter()) {
        *slot = *value;
    }
    stats::estimate_p95_from_buckets(&arr, latency_count)
}

/// Err menyeberang sebagai throw; wrapper JS jatuh ke fallback
/// (yang melempar TypeError persis gcf.js asli bila bentuknya salah).
#[napi]
pub fn encode_gcf_json(json: String) -> napi::Result<String> {
    gcf::encode_gcf_json(&json).map_err(|e| napi::Error::from_reason(e))
}

#[napi(object)]
#[derive(Debug, Clone, PartialEq)]
pub struct DeduplicatedLines {
    pub text: String,
    pub changed: bool,
}

#[napi]
pub fn deduplicate_lines(s: String) -> DeduplicatedLines {
    let (text, changed) = rtk::deduplicate_lines(&s);
    DeduplicatedLines { text, changed }
}

#[napi]
pub fn normalize_command(cmd: String) -> String {
    rtk::normalize_command(&cmd)
}

// ─── R3: deteksi PII + liteText kompresi konteks ─────────────────────────
// Wrapper napi tipis; logika murni di pii.rs/compress.rs. Gerbang
// İ/Σ dan normalisasi pola kustom ada di wrapper JS (native.js /
// piiMasking.js), sama pola R1/R2.

#[napi(object)]
#[derive(Debug, Clone, PartialEq)]
pub struct PiiSpanOut {
    pub start: u32,
    pub end: u32,
    #[napi(js_name = "type")]
    pub kind: String,
    pub value: String,
}

/// Span PII (koordinat UTF-16) untuk teks + pola kustom yang sudah
/// ternormalisasi di JS.
#[napi]
pub fn detect_pii_spans(text: String, patterns: Vec<String>) -> Vec<PiiSpanOut> {
    pii::detect_pii_spans(&text, &patterns)
        .into_iter()
        .map(|s| PiiSpanOut {
            start: s.start,
            end: s.end,
            kind: s.kind.to_owned(),
            value: s.value,
        })
        .collect()
}

#[napi]
pub fn luhn_valid(digits: String) -> bool {
    pii::luhn_valid(&digits)
}

/// `liteText` contextCompression.js (whitespace di luar fence).
#[napi]
pub fn lite_text(text: String) -> String {
    compress::lite_text(&text)
}

// ─── R4: matematika freeScore + inti drift latensi ───────────────────────
// Wrapper napi tipis; logika murni di free_score.rs/latency.rs.
// Koersi Number(...)/|| 0 dan string reason ada di wrapper JS
// (native.js / freeScore.js / latency.js), sama pola R1-R3.

/// Batas bawah Wilson; None = null di JS (total <= 0 / tak finite).
#[napi]
pub fn wilson_lower_bound(successes: f64, total: f64, z: f64) -> Option<f64> {
    free_score::wilson_lower_bound(successes, total, z)
}

/// Skor latensi p95; None = null di JS (p95 tidak diketahui).
#[napi]
pub fn latency_score(p95_ms: f64) -> Option<f64> {
    free_score::latency_score(p95_ms)
}

/// Bobot peluruhan waktu 0.5^(umur/12 jam).
#[napi]
pub fn time_decay_weight(age_ms: f64) -> f64 {
    free_score::time_decay_weight(age_ms)
}

/// Inti kombinasi scoreFreeModel, diratakan: bobot ternormalisasi
/// per komponen sebagai field terpisah (wrapper JS merakit objek
/// weights {s,l,a,q,c}-nya). score/raw None = null di JS.
#[napi(object)]
#[derive(Debug, Clone, PartialEq)]
pub struct CombinedFreeScore {
    pub score: Option<f64>,
    pub confidence: f64,
    pub ranked: bool,
    pub raw: Option<f64>,
    pub weight_s: f64,
    pub weight_l: f64,
    pub weight_a: f64,
    pub weight_q: f64,
    pub weight_c: f64,
}

/// Komponen null menyeberang sebagai null/undefined -> None;
/// komponen NaN tetap Some(NaN) dan meracuni raw, persis JS.
#[napi]
pub fn combine_free_score(
    s: Option<f64>,
    l: Option<f64>,
    a: Option<f64>,
    q: Option<f64>,
    c: Option<f64>,
    n: f64,
    gated: bool,
) -> CombinedFreeScore {
    let r = free_score::combine_free_score([s, l, a, q, c], n, gated);
    CombinedFreeScore {
        score: r.score,
        confidence: r.confidence,
        ranked: r.ranked,
        raw: r.raw,
        weight_s: r.weights[0],
        weight_l: r.weights[1],
        weight_a: r.weights[2],
        weight_q: r.weights[3],
        weight_c: r.weights[4],
    }
}

/// Keputusan drift latensi; rasio *_raw belum dibulatkan untuk
/// string reason JS, ttft/tps_ratio yang dilaporkan (2 desimal).
#[napi(object)]
#[derive(Debug, Clone, PartialEq)]
pub struct LatencyDriftOut {
    pub drift: bool,
    pub ttft_ratio: Option<f64>,
    pub tps_ratio: Option<f64>,
    pub ttft_ratio_raw: Option<f64>,
    pub tps_ratio_raw: Option<f64>,
}

#[napi]
#[allow(clippy::too_many_arguments)]
pub fn detect_latency_drift(
    has_baseline: bool,
    samples: f64,
    current_ok: bool,
    baseline_ttft_ms: f64,
    baseline_tokens_per_sec: f64,
    current_ttft_ms: f64,
    current_tokens_per_sec: f64,
) -> LatencyDriftOut {
    let r = latency::detect_latency_drift(
        has_baseline,
        samples,
        current_ok,
        baseline_ttft_ms,
        baseline_tokens_per_sec,
        current_ttft_ms,
        current_tokens_per_sec,
    );
    LatencyDriftOut {
        drift: r.drift,
        ttft_ratio: r.ttft_ratio,
        tps_ratio: r.tps_ratio,
        ttft_ratio_raw: r.ttft_ratio_raw,
        tps_ratio_raw: r.tps_ratio_raw,
    }
}

/// Baseline latensi sesudah rata-rata jalan satu pengukuran.
#[napi(object)]
#[derive(Debug, Clone, PartialEq)]
pub struct LatencyBaselineOut {
    pub samples: f64,
    pub ttft_ms: f64,
    pub tokens_per_sec: f64,
}

#[napi]
pub fn update_latency_baseline(
    has_baseline: bool,
    prev_samples: f64,
    prev_ttft_ms: f64,
    prev_tokens_per_sec: f64,
    measured_ttft_ms: f64,
    measured_tokens_per_sec: f64,
) -> LatencyBaselineOut {
    let b = latency::update_latency_baseline(
        has_baseline,
        prev_samples,
        prev_ttft_ms,
        prev_tokens_per_sec,
        measured_ttft_ms,
        measured_tokens_per_sec,
    );
    LatencyBaselineOut {
        samples: b.samples,
        ttft_ms: b.ttft_ms,
        tokens_per_sec: b.tokens_per_sec,
    }
}

#[napi]
pub fn sort_pool_order(
    size_orders: Vec<f64>,
    speed_ranks: Vec<f64>,
    providers: Vec<String>,
    model_ids: Vec<String>,
) -> Vec<u32> {
    catalog::sort_pool_order(&size_orders, &speed_ranks, &providers, &model_ids)
}

// ─── R5: likelihood, XP, fairshare, keyRules, ladder ─────────────────────
// Wrapper napi tipis; gerbang input + fallback identik di native.js.

/// Kontribusi diratakan: indeks entri asal + hasil + LR.
#[napi(object)]
#[derive(Debug, Clone, PartialEq)]
pub struct CombinedEvidenceOut {
    pub log_likelihood_ratio: f64,
    pub prior_fake: f64,
    pub posterior_fake: f64,
    pub contribution_indices: Vec<u32>,
    pub contribution_results: Vec<String>,
    pub contribution_lrs: Vec<f64>,
}

#[napi]
pub fn combine_evidence(
    lr_keys: Vec<String>,
    results: Vec<String>,
    prior_fake: f64,
) -> CombinedEvidenceOut {
    let entries: Vec<(&str, &str)> = lr_keys
        .iter()
        .map(String::as_str)
        .zip(results.iter().map(String::as_str))
        .collect();
    let r = likelihood::combine_evidence(&entries, prior_fake);
    CombinedEvidenceOut {
        log_likelihood_ratio: r.log_likelihood_ratio,
        prior_fake: r.prior_fake,
        posterior_fake: r.posterior_fake,
        contribution_indices: r.contributions.iter().map(|c| c.index as u32).collect(),
        contribution_results: r.contributions.iter().map(|c| c.result.to_owned()).collect(),
        contribution_lrs: r.contributions.iter().map(|c| c.lr).collect(),
    }
}

#[napi(object)]
#[derive(Debug, Clone, PartialEq)]
pub struct RocCalibrationOut {
    pub threshold: f64,
    pub tpr: f64,
    pub fpr: f64,
    pub youden_j: f64,
    pub auc: f64,
    pub n_fake: u32,
    pub n_genuine: u32,
}

/// None = null di JS (korpus tidak punya kedua kelas).
#[napi]
pub fn calibrate_roc_threshold(scores: Vec<f64>, fake: Vec<bool>) -> Option<RocCalibrationOut> {
    likelihood::calibrate_roc_threshold(&scores, &fake).map(|r| RocCalibrationOut {
        threshold: r.threshold,
        tpr: r.tpr,
        fpr: r.fpr,
        youden_j: r.youden_j,
        auc: r.auc,
        n_fake: r.n_fake as u32,
        n_genuine: r.n_genuine as u32,
    })
}

#[napi]
pub fn xp_for_level(level: f64) -> f64 { gamification_xp::xp_for_level(level) }

#[napi]
pub fn cumulative_xp_for_level(level: f64) -> f64 { gamification_xp::cumulative_xp_for_level(level) }

#[napi]
pub fn calculate_level(total_xp: f64) -> f64 { gamification_xp::calculate_level(total_xp) }

#[napi]
pub fn xp_to_next_level(total_xp: f64) -> f64 { gamification_xp::xp_to_next_level(total_xp) }

#[napi]
pub fn level_title(level: f64) -> String { gamification_xp::level_title(level).to_owned() }

#[napi]
pub fn level_tier(level: f64) -> String { gamification_xp::level_tier(level).to_owned() }

#[napi]
pub fn fairshare_window_sum(
    epochs: Vec<f64>,
    tokens: Vec<f64>,
    t: f64,
    bucket_ms: f64,
    bucket_count: f64,
) -> f64 {
    fairshare::window_sum(&epochs, &tokens, t, bucket_ms, bucket_count)
}

#[napi(object)]
#[derive(Debug, Clone, PartialEq)]
pub struct FairshareAddOut {
    pub slot_index: u32,
    pub slot_epoch: f64,
    pub slot_tokens: f64,
    pub window_sum: f64,
}

#[napi]
pub fn fairshare_add_slot(
    epochs: Vec<f64>,
    tokens: Vec<f64>,
    t: f64,
    bucket_ms: f64,
    bucket_count: f64,
    add_tokens: f64,
) -> FairshareAddOut {
    let r = fairshare::add_slot(&epochs, &tokens, t, bucket_ms, bucket_count, add_tokens);
    FairshareAddOut {
        slot_index: r.slot_index as u32,
        slot_epoch: r.slot_epoch,
        slot_tokens: r.slot_tokens,
        window_sum: r.window_sum,
    }
}

#[napi(object)]
#[derive(Debug, Clone, PartialEq)]
pub struct FairshareCheckOut {
    pub allowed: bool,
    pub share: f64,
    pub limit: Option<f64>,
    pub remaining: Option<f64>,
}

#[napi]
pub fn fairshare_check_core(
    enabled: bool,
    current: f64,
    estimated_tokens: f64,
    limit: Option<f64>,
) -> FairshareCheckOut {
    let r = fairshare::check_core(enabled, current, estimated_tokens, limit);
    FairshareCheckOut {
        allowed: r.allowed,
        share: r.share,
        limit: r.limit,
        remaining: r.remaining,
    }
}

#[napi]
pub fn fairshare_order_by_share(shares: Vec<f64>) -> Vec<u32> {
    fairshare::order_by_share(&shares).into_iter().map(|i| i as u32).collect()
}

#[napi]
pub fn fairshare_snapshot_order(shares: Vec<f64>) -> Vec<u32> {
    fairshare::snapshot_order(&shares).into_iter().map(|i| i as u32).collect()
}

/// Aturan routing diratakan; `present` false = null di JS.
#[napi(object)]
#[derive(Debug, Clone, Default, PartialEq)]
pub struct KeyRulesOut {
    pub present: bool,
    pub allow_combos: Option<Vec<String>>,
    pub allow_models: Option<Vec<String>>,
    pub allow_tiers: Option<Vec<String>>,
    pub max_power: Option<f64>,
    pub default_tier: Option<String>,
    pub context_compression: Option<String>,
    pub chaos_mode: Option<String>,
}

fn key_rules_out(rules: Option<key_rules::RoutingRules>) -> KeyRulesOut {
    match rules {
        Some(r) => KeyRulesOut {
            present: true,
            allow_combos: r.allow_combos,
            allow_models: r.allow_models,
            allow_tiers: r.allow_tiers,
            max_power: r.max_power,
            default_tier: r.default_tier,
            context_compression: r.context_compression,
            chaos_mode: r.chaos_mode,
        },
        None => KeyRulesOut::default(),
    }
}

#[napi(object)]
#[derive(Debug, Clone, PartialEq)]
pub struct ValidateKeyRulesOut {
    pub ok: bool,
    pub error: Option<String>,
    pub value: KeyRulesOut,
}

fn routing_rules_from_out(out: KeyRulesOut) -> Option<key_rules::RoutingRules> {
    out.present.then_some(key_rules::RoutingRules {
        allow_combos: out.allow_combos,
        allow_models: out.allow_models,
        allow_tiers: out.allow_tiers,
        max_power: out.max_power,
        default_tier: out.default_tier,
        context_compression: out.context_compression,
        chaos_mode: out.chaos_mode,
    })
}

#[napi]
pub fn validate_routing_rules(input: KeyRulesOut) -> ValidateKeyRulesOut {
    let r = key_rules::validate_routing_rules(
        input.allow_combos.as_deref(),
        input.allow_models.as_deref(),
        input.allow_tiers.as_deref(),
        input.max_power,
        input.default_tier.as_deref(),
        input.context_compression.as_deref(),
        input.chaos_mode.as_deref(),
    );
    ValidateKeyRulesOut { ok: r.ok, error: r.error, value: key_rules_out(r.value) }
}

#[napi]
pub fn merge_key_rules(template: KeyRulesOut, key: KeyRulesOut) -> KeyRulesOut {
    let template = routing_rules_from_out(template);
    let key = routing_rules_from_out(key);
    key_rules_out(key_rules::merge_key_rules(template.as_ref(), key.as_ref()))
}

#[napi]
pub fn power_from_model_id(model_id: String) -> f64 {
    ladder::power_from_model_id(&model_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hello_matches_js_fallback() {
        assert_eq!(hello_string(), "hello from yur-native");
    }

    #[test]
    fn estimate_tokens_matches_js_formula() {
        // Math.max(1, Math.ceil(chars / 4))
        assert_eq!(estimate_tokens_value(0.0), 1.0);
        assert_eq!(estimate_tokens_value(1.0), 1.0);
        assert_eq!(estimate_tokens_value(4.0), 1.0);
        assert_eq!(estimate_tokens_value(5.0), 2.0);
        assert_eq!(estimate_tokens_value(100.0), 25.0);
        assert_eq!(estimate_tokens_value(101.0), 26.0);
        assert_eq!(estimate_tokens_value(-100.0), 1.0);
        assert_eq!(estimate_tokens_value(f64::INFINITY), f64::INFINITY);
        assert!(estimate_tokens_value(f64::NAN).is_nan());
    }

    #[test]
    fn family_of_claim_order_and_case() {
        assert_eq!(family_of_claim_str("claude-opus-4"), Some("claude"));
        assert_eq!(family_of_claim_str("GPT-5"), Some("gpt"));
        assert_eq!(family_of_claim_str("gemini-2.5-flash"), Some("gemini"));
        assert_eq!(family_of_claim_str("meta ai llama"), Some("llama"));
        assert_eq!(family_of_claim_str("chatgpt-4o"), Some("gpt"));
        // Dua keluarga disebut: urutan daftar yang menang (claude dulu).
        assert_eq!(family_of_claim_str("openai/gpt-4o claude"), Some("claude"));
        // "L3" bukan kata kunci keluarga (kasus nyata di scan.js).
        assert_eq!(family_of_claim_str("koboldcpp/L3-8B-Stheno"), None);
        assert_eq!(family_of_claim_str(""), None);
        assert_eq!(family_of_claim_str("model-tak-dikenal-xyz"), None);
        // Tanda Kelvin U+212A di-lowercase jadi "k" di JS maupun Rust.
        assert_eq!(family_of_claim_str("\u{212A}imi-k3"), Some("kimi"));
    }

    #[test]
    fn fingerprint_boundaries_match_scan_js() {
        // gemini ref 19, toleransi max(3, round(3.8)) = 4.
        let fp = tokenizer_fingerprint_value(19.0, "gemini-2.5-flash");
        assert_eq!(fp.family.as_deref(), Some("gemini"));
        assert_eq!(fp.reference, Some(19.0));
        assert_eq!(fp.tolerance, Some(4.0));
        assert_eq!(fp.diff, Some(0.0));
        assert_eq!(fp.result, "pass");
        assert_eq!(tokenizer_fingerprint_value(15.0, "gemini").result, "pass");
        assert_eq!(tokenizer_fingerprint_value(23.0, "gemini").result, "pass");
        assert_eq!(tokenizer_fingerprint_value(14.0, "gemini").result, "fail");
        assert_eq!(tokenizer_fingerprint_value(24.0, "gemini").result, "fail");
        // llama ref 38, toleransi max(3, round(7.6)) = 8.
        assert_eq!(tokenizer_fingerprint_value(38.0, "llama-3-8b").tolerance, Some(8.0));
        assert_eq!(tokenizer_fingerprint_value(30.0, "llama").result, "pass");
        assert_eq!(tokenizer_fingerprint_value(46.0, "llama").result, "pass");
        assert_eq!(tokenizer_fingerprint_value(29.0, "llama").result, "fail");
        assert_eq!(tokenizer_fingerprint_value(47.0, "llama").result, "fail");
        // Keluarga dikenal tapi belum terukur / tak dikenal: inconclusive.
        let fp = tokenizer_fingerprint_value(19.0, "claude-opus-4");
        assert_eq!(fp.family.as_deref(), Some("claude"));
        assert_eq!(fp.reference, None);
        assert_eq!(fp.result, "inconclusive");
        let fp = tokenizer_fingerprint_value(19.0, "unknown-xyz");
        assert_eq!(fp.family, None);
        assert_eq!(fp.result, "inconclusive");
        // Delta NaN jatuh ke fail, persis kode asli (diff NaN > toleransi).
        let fp = tokenizer_fingerprint_value(f64::NAN, "gemini");
        assert_eq!(fp.result, "fail");
        assert!(fp.diff.is_some_and(f64::is_nan));
    }

    #[test]
    fn js_math_round_half_up() {
        assert_eq!(js_math_round(2.5), 3.0);
        assert_eq!(js_math_round(-2.5), -2.0);
        assert_eq!(js_math_round(3.8), 4.0);
        assert_eq!(js_math_round(7.6), 8.0);
    }
}

// R6 translator wrappers
#[napi]
pub fn translator_adjust_max_tokens(input: String) -> Option<String> { translator::translator_adjust_max_tokens_json(&input) }
#[napi]
pub fn translator_filter_to_open_ai_format(input: String) -> Option<String> { translator::translator_filter_to_open_ai_format_json(&input) }
#[napi]
pub fn translator_normalize_responses_input(input: String) -> Option<String> { translator::translator_normalize_responses_input_json(&input) }
#[napi]
pub fn translator_clamp_responses_call_id(input: String) -> Option<String> { translator::translator_clamp_responses_call_id_json(&input) }
#[napi]
pub fn translator_coerce_responses_arguments(input: String) -> Option<String> { translator::translator_coerce_responses_arguments_json(&input) }
#[napi]
pub fn translator_coerce_responses_output(input: String) -> Option<String> { translator::translator_coerce_responses_output_json(&input) }
#[napi]
pub fn translator_convert_responses_api_format(input: String) -> Option<String> { translator::translator_convert_responses_api_format_json(&input) }
#[napi]
pub fn translator_last_cacheable_tool_index(input: String) -> Option<String> { translator::translator_last_cacheable_tool_index_json(&input) }
#[napi]
pub fn translator_has_valid_content(input: String) -> Option<String> { translator::translator_has_valid_content_json(&input) }
#[napi]
pub fn translator_fix_tool_use_ordering(input: String) -> Option<String> { translator::translator_fix_tool_use_ordering_json(&input) }
#[napi]
pub fn translator_ensure_trailing_user_turn(input: String) -> Option<String> { translator::translator_ensure_trailing_user_turn_json(&input) }
#[napi]
pub fn translator_hoist_tool_result_images(input: String) -> Option<String> { translator::translator_hoist_tool_result_images_json(&input) }
#[napi]
pub fn translator_normalize_claude_passthrough(input: String) -> Option<String> { translator::translator_normalize_claude_passthrough_json(&input) }
#[napi]
pub fn translator_anchor_claude_cache(input: String) -> Option<String> { translator::translator_anchor_claude_cache_json(&input) }
#[napi]
pub fn translator_count_cache_control_blocks(input: String) -> Option<String> { translator::translator_count_cache_control_blocks_json(&input) }
#[napi]
pub fn translator_convert_open_ai_content_to_parts(input: String) -> Option<String> { translator::translator_convert_open_ai_content_to_parts_json(&input) }
#[napi]
pub fn translator_extract_text_content(input: String) -> Option<String> { translator::translator_extract_text_content_json(&input) }
#[napi]
pub fn translator_clean_json_schema_for_antigravity(input: String) -> Option<String> { translator::translator_clean_json_schema_for_antigravity_json(&input) }
#[napi]
pub fn translator_sanitize_function_response_payload(input: String) -> Option<String> { translator::translator_sanitize_function_response_payload_json(&input) }
#[napi]
pub fn translator_normalize_gemini_contents(input: String) -> Option<String> { translator::translator_normalize_gemini_contents_json(&input) }
#[napi]
pub fn translator_to_open_ai_finish(input: String) -> Option<String> { translator::translator_to_open_ai_finish_json(&input) }
#[napi]
pub fn translator_from_open_ai_finish(input: String) -> Option<String> { translator::translator_from_open_ai_finish_json(&input) }
#[napi]
pub fn translator_is_adaptive_thinking_unsupported(input: String) -> Option<String> { translator::translator_is_adaptive_thinking_unsupported_json(&input) }
#[napi]
pub fn translator_is_valid_claude_signature(input: String) -> Option<String> { translator::translator_is_valid_claude_signature_json(&input) }
// Translator pivot batch #1: request OpenAI -> Claude/Gemini/Antigravity.
#[napi]
pub fn translator_openai_to_claude_request(input: String) -> Option<String> { translator::translator_openai_to_claude_request_json(&input) }
#[napi]
pub fn translator_openai_to_gemini_request(input: String) -> Option<String> { translator::translator_openai_to_gemini_request_json(&input) }
#[napi]
pub fn translator_openai_to_antigravity_request(input: String) -> Option<String> { translator::translator_openai_to_antigravity_request_json(&input) }
// Translator pivot batch #2: response Claude/Gemini/Antigravity -> OpenAI.
#[napi]
pub fn translator_claude_to_openai_response(input: String) -> Option<String> { translator::translator_claude_to_openai_response_json(&input) }
#[napi]
pub fn translator_gemini_to_openai_response(input: String) -> Option<String> { translator::translator_gemini_to_openai_response_json(&input) }

// Executor batch #1: executor_plan per format (yur-executor).
#[napi]
pub fn executor_plan(input: String) -> Option<String> {
    yur_executor::executor_plan_json(&input)
}

// System-inject: rencana 0/1 op dari proyeksi field (system_inject.rs),
// JS menerapkan ke referensi asli. None = fallback JS asli.
#[napi]
pub fn system_inject_plan(input: String) -> Option<String> {
    system_inject::system_inject_plan_json(&input)
}

// Chat-script: rencana 0/1 op dari proyeksi sadar-dispatch
// (chat_script.rs), isi turns tidak menyeberang. None = fallback.
#[napi]
pub fn chat_script_plan(input: String) -> Option<String> {
    chat_script::chat_script_plan_json(&input)
}
