//! R4 — matematika murni `freeScore.js` (skor peringkat penyedia
//! gratis): batas bawah Wilson, skor latensi log-linear, peluruhan
//! waktu, dan inti kombinasi `scoreFreeModel` (normalisasi ulang
//! bobot atas komponen yang ada + penyusutan ke prior).
//!
//! Yang TETAP di JS: pemetaan verdict keaslian (string -> Q/gerbang),
//! koersi `Number(...)`/`|| 0`, jepit kuota, dan bentuk objek hasil.
//! Yang menyeberang hanya angka primitif; komponen yang tidak ada
//! menyeberang sebagai `None` (null di JS), bukan 0 — komponen null
//! dibuang dari normalisasi, komponen 0 tetap berbobot.
//!
//! Konstanta di bawah cermin persis `freeScore.js` (WEIGHTS, PRIOR,
//! CONFIDENCE_K, MIN_SAMPLES, WILSON_Z, LATENCY_REF_MS,
//! LATENCY_MAX_MS) dan cermin fallback di `native.js`; korpus
//! paritas `tests/unit/native-r4.test.js` menjaga ketiganya tidak
//! bergeser. Rumus/bobot tidak diubah dari aslinya.

/// Bobot komponen (s, l, a, q, c) sebelum normalisasi ulang.
pub const WEIGHTS: [f64; 5] = [0.35, 0.2, 0.2, 0.15, 0.1];
/// Prior penyusutan: model tanpa data condong ke skor tengah.
pub const PRIOR: f64 = 0.5;
/// Konstanta confidence: confidence = n/(n+CONFIDENCE_K).
pub const CONFIDENCE_K: f64 = 10.0;
/// Sampel efektif minimum supaya masuk peringkat.
pub const MIN_SAMPLES: f64 = 20.0;
/// z untuk interval Wilson 95%.
pub const WILSON_Z: f64 = 1.96;
/// Acuan rumus latensi: p95 = 500 ms -> 1, p95 = 20000 ms -> 0.
pub const LATENCY_REF_MS: f64 = 500.0;
pub const LATENCY_MAX_MS: f64 = 20000.0;
/// Paruh waktu peluruhan: bobot 0.5 tiap 12 jam.
pub const HALF_LIFE_MS: f64 = 12.0 * 3600.0 * 1000.0;

/// `Math.max`/`Math.min` JS menyebarkan NaN; `f64::max` Rust tidak.
/// Sama seperti helper di stats.rs — diulang di sini supaya modul
/// ini berdiri sendiri (pola modul R2/R3).
fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.max(b)
    }
}

fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.min(b)
    }
}

/// Jepit 0..1 persis `Math.max(0, Math.min(1, x))` JS, termasuk
/// NaN yang tetap NaN (bukan dibuang seperti `f64::clamp` yang
/// malah panik pada NaN).
fn clamp01(x: f64) -> f64 {
    js_max(0.0, js_min(1.0, x))
}

/// Bobot peluruhan waktu `0.5^(umur/12 jam)` (timeDecayWeight).
/// Umur tidak finite atau <= 0 (termasuk umur negatif: bucket dari
/// masa depan) -> 1, persis gerbang JS-nya. Wrapper JS hanya
/// mendelegasikan angka; koersi bukan-angka tetap di sana karena
/// aslinya tidak mengoersi (`Number.isFinite("100")` itu false).
pub fn time_decay_weight(age_ms: f64) -> f64 {
    if !age_ms.is_finite() || age_ms <= 0.0 {
        return 1.0;
    }
    0.5f64.powf(age_ms / HALF_LIFE_MS)
}

/// Batas bawah interval Wilson untuk proporsi sukses
/// (wilsonLowerBound). `successes`/`total` sudah dikoersi
/// `Number(...)` oleh wrapper JS. None bila total <= 0 atau salah
/// satu tidak finite. Proporsi dijepit 0..1 dulu, jadi sukses >
/// total atau sukses negatif tidak meledakkan rumus. z NaN ->
/// hasil NaN, persis JS (jepitnya menyebarkan NaN).
pub fn wilson_lower_bound(successes: f64, total: f64, z: f64) -> Option<f64> {
    let n = total;
    let k = successes;
    if !n.is_finite() || !k.is_finite() || n <= 0.0 {
        return None;
    }
    let p = clamp01(k / n);
    let z2 = z * z;
    let denom = 1.0 + z2 / n;
    let centre = p + z2 / (2.0 * n);
    let margin = z * ((p * (1.0 - p) + z2 / (4.0 * n)) / n).sqrt();
    Some(clamp01((centre - margin) / denom))
}

/// Skor latensi dari p95 (ms): 1 pada <=500 ms, 0 pada >=20000 ms,
/// log-linear di antaranya (latencyScore). `p95_ms` sudah
/// `Number(...)` dari wrapper JS, jadi null menyeberang sebagai 0
/// dan undefined sebagai NaN — keduanya None di sini, sama seperti
/// JS mengembalikan null untuk keduanya.
pub fn latency_score(p95_ms: f64) -> Option<f64> {
    if !p95_ms.is_finite() || p95_ms <= 0.0 {
        return None;
    }
    let raw = 1.0 - (p95_ms / LATENCY_REF_MS).ln() / (LATENCY_MAX_MS / LATENCY_REF_MS).ln();
    Some(clamp01(raw))
}

/// Hasil inti kombinasi scoreFreeModel. `weights` adalah bobot
/// ternormalisasi yang benar-benar dipakai (0 untuk komponen null;
/// semua 0 bila tidak ada komponen sama sekali).
#[derive(Debug, Clone, PartialEq)]
pub struct CombinedScore {
    pub score: Option<f64>,
    pub confidence: f64,
    pub ranked: bool,
    pub raw: Option<f64>,
    pub weights: [f64; 5],
}

/// Inti `scoreFreeModel`: normalisasi ulang bobot atas komponen
/// yang tersedia, raw = jumlah berbobot, lalu penyusutan
/// `100 * (confidence*raw + (1-confidence)*PRIOR)` dengan
/// confidence = n/(n+10). Urutan penjumlahan s,l,a,q,c dipertahankan
/// persis JS supaya float-nya tidak bergeser.
///
/// `components` = [s, l, a, q, c], None = komponen dibuang.
/// `n` = sampel efektif (sukses+gagal tertimbang peluruhan, sudah
/// dihitung JS dengan koersi `|| 0`-nya — NaN di sukses/gagal
/// menjadi 0 di n tapi tetap membuat komponen S null, jadi n tidak
/// boleh diturunkan ulang di sini). `gated` = verdict palsu:
/// skor None dan tidak ranked, tapi raw/bobot/confidence tetap
/// dihitung seperti JS aslinya.
pub fn combine_free_score(components: [Option<f64>; 5], n: f64, gated: bool) -> CombinedScore {
    let mut weights = [0.0f64; 5];
    let mut w_sum = 0.0;
    for i in 0..5 {
        weights[i] = if components[i].is_none() { 0.0 } else { WEIGHTS[i] };
        w_sum += weights[i];
    }
    if w_sum > 0.0 {
        for w in weights.iter_mut() {
            *w /= w_sum;
        }
    }

    let raw = if w_sum > 0.0 {
        let mut acc = 0.0;
        for i in 0..5 {
            acc += weights[i] * components[i].unwrap_or(0.0);
        }
        Some(acc)
    } else {
        None
    };

    let confidence = n / (n + CONFIDENCE_K);
    let score = if gated || raw.is_none() {
        None
    } else {
        Some(100.0 * (confidence * raw.unwrap() + (1.0 - confidence) * PRIOR))
    };
    let ranked = !gated && raw.is_some() && n >= MIN_SAMPLES;

    CombinedScore {
        score,
        confidence,
        ranked,
        raw,
        weights,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn approx(a: f64, b: f64) {
        assert!((a - b).abs() < 1e-12, "{a} != {b}");
    }

    #[test]
    fn wilson_golden_values_from_js() {
        // Nilai golden dihitung dari rumus JS aslinya.
        approx(wilson_lower_bound(1.0, 1.0, WILSON_Z).unwrap(), 0.20654329147389294);
        approx(wilson_lower_bound(9.0, 10.0, WILSON_Z).unwrap(), 0.5958436145024277);
        approx(wilson_lower_bound(900.0, 1000.0, WILSON_Z).unwrap(), 0.8798476375941197);
        approx(wilson_lower_bound(100.0, 100.0, WILSON_Z).unwrap(), 0.963005192523998);
        approx(wilson_lower_bound(19.0, 20.0, WILSON_Z).unwrap(), 0.7638641064874331);
        // Hitungan pecahan (tertimbang peluruhan) sah.
        approx(wilson_lower_bound(2.5, 7.5, WILSON_Z).unwrap(), 0.10968357558501168);
    }

    #[test]
    fn wilson_edges() {
        assert_eq!(wilson_lower_bound(0.0, 0.0, WILSON_Z), None);
        assert_eq!(wilson_lower_bound(5.0, 0.0, WILSON_Z), None);
        assert_eq!(wilson_lower_bound(5.0, -3.0, WILSON_Z), None);
        assert_eq!(wilson_lower_bound(f64::NAN, 10.0, WILSON_Z), None);
        assert_eq!(wilson_lower_bound(5.0, f64::NAN, WILSON_Z), None);
        assert_eq!(wilson_lower_bound(f64::INFINITY, 10.0, WILSON_Z), None);
        assert_eq!(wilson_lower_bound(5.0, f64::INFINITY, WILSON_Z), None);
        // 0 sukses -> tepat 0; sukses negatif dijepit ke proporsi 0.
        assert_eq!(wilson_lower_bound(0.0, 50.0, WILSON_Z), Some(0.0));
        assert_eq!(wilson_lower_bound(-1.0, 10.0, WILSON_Z), Some(0.0));
        // Sukses > total dijepit ke proporsi 1 (sama seperti 3/3).
        approx(
            wilson_lower_bound(5.0, 3.0, WILSON_Z).unwrap(),
            0.4384939195509822,
        );
        // z khusus dan z NaN (JS: NaN menyebar lewat jepit).
        approx(wilson_lower_bound(9.0, 10.0, 0.0).unwrap(), 0.9);
        assert!(wilson_lower_bound(9.0, 10.0, f64::NAN).unwrap().is_nan());
        // n kecil kalah dari n besar pada proporsi mentah yang sama.
        assert!(
            wilson_lower_bound(9.0, 10.0, WILSON_Z).unwrap()
                < wilson_lower_bound(900.0, 1000.0, WILSON_Z).unwrap()
        );
    }

    #[test]
    fn latency_score_golden_and_edges() {
        approx(latency_score(500.0).unwrap(), 1.0);
        approx(latency_score(20000.0).unwrap(), 0.0);
        approx(latency_score(2000.0).unwrap(), 0.6241963505817849);
        approx(latency_score(1000.0).unwrap(), 0.8120981752908925);
        approx(latency_score(15000.0).unwrap(), 0.07798630343719959);
        // Dijepit di luar rentang acuan.
        assert_eq!(latency_score(100.0), Some(1.0));
        assert_eq!(latency_score(1.0), Some(1.0));
        assert_eq!(latency_score(50000.0), Some(0.0));
        assert_eq!(latency_score(1e9), Some(0.0));
        // p95 tidak diketahui: 0 (dari Number(null)), negatif, NaN,
        // tak hingga -> None, bukan 0.
        assert_eq!(latency_score(0.0), None);
        assert_eq!(latency_score(-250.0), None);
        assert_eq!(latency_score(f64::NAN), None);
        assert_eq!(latency_score(f64::INFINITY), None);
    }

    #[test]
    fn time_decay_weight_half_life_and_edges() {
        assert_eq!(time_decay_weight(0.0), 1.0);
        // Umur negatif (bucket masa depan) -> 1, bukan >1.
        assert_eq!(time_decay_weight(-3600_000.0), 1.0);
        assert_eq!(time_decay_weight(f64::NAN), 1.0);
        assert_eq!(time_decay_weight(f64::INFINITY), 1.0);
        assert_eq!(time_decay_weight(f64::NEG_INFINITY), 1.0);
        approx(time_decay_weight(HALF_LIFE_MS), 0.5);
        approx(time_decay_weight(2.0 * HALF_LIFE_MS), 0.25);
        approx(time_decay_weight(HALF_LIFE_MS / 2.0), 0.7071067811865476);
        approx(time_decay_weight(3600_000.0), 0.9438743126816935);
        // Umur sangat tua mendekati 0 tapi tidak negatif.
        let old = time_decay_weight(365.0 * 24.0 * 3600_000.0);
        assert!(old >= 0.0 && old < 1e-200);
    }

    #[test]
    fn combine_all_components_present() {
        let r = combine_free_score(
            [Some(1.0), Some(1.0), Some(1.0), Some(1.0), Some(1.0)],
            1000.0,
            false,
        );
        approx(r.raw.unwrap(), 1.0);
        approx(r.weights.iter().sum(), 1.0);
        approx(r.confidence, 1000.0 / 1010.0);
        approx(r.score.unwrap(), 100.0 * (1000.0 / 1010.0 + (10.0 / 1010.0) * 0.5));
        assert!(r.ranked);
    }

    #[test]
    fn combine_null_components_renormalize() {
        // Tanpa latensi & kuota: bobot tersisa .35/.20/.15 -> /0.70.
        let r = combine_free_score(
            [Some(0.8), None, Some(0.6), Some(0.5), None],
            100.0,
            false,
        );
        approx(r.weights[0], 0.35 / 0.7);
        assert_eq!(r.weights[1], 0.0);
        approx(r.weights[2], 0.2 / 0.7);
        approx(r.weights[3], 0.15 / 0.7);
        assert_eq!(r.weights[4], 0.0);
        approx(r.weights.iter().sum(), 1.0);
        approx(
            r.raw.unwrap(),
            (0.35 / 0.7) * 0.8 + (0.2 / 0.7) * 0.6 + (0.15 / 0.7) * 0.5,
        );
    }

    #[test]
    fn combine_no_components_and_gated() {
        // Semua null: raw/score None, bobot semua 0, tidak ranked —
        // confidence tetap n/(n+10) seperti JS.
        let r = combine_free_score([None; 5], 100.0, false);
        assert_eq!(r.raw, None);
        assert_eq!(r.score, None);
        assert_eq!(r.weights, [0.0; 5]);
        assert!(!r.ranked);
        approx(r.confidence, 100.0 / 110.0);

        // Gated (palsu): skor None + tidak ranked, raw tetap dihitung.
        let r = combine_free_score(
            [Some(1.0), Some(1.0), Some(1.0), None, Some(1.0)],
            1000.0,
            true,
        );
        assert_eq!(r.score, None);
        assert!(!r.ranked);
        approx(r.raw.unwrap(), 1.0);
    }

    #[test]
    fn combine_shrinkage_and_ranked_threshold() {
        // n=0: confidence 0 -> skor tepat prior*100 = 50 (komponen
        // Q saja yang ada, seperti scoreFreeModel tanpa data).
        let r = combine_free_score([None, None, None, Some(0.5), None], 0.0, false);
        assert_eq!(r.confidence, 0.0);
        approx(r.score.unwrap(), 50.0);
        assert!(!r.ranked);
        // Ambang ranked: 19 belum, 20 persis sudah.
        let comps = [Some(0.9), None, None, Some(1.0), None];
        assert!(!combine_free_score(comps, 19.0, false).ranked);
        assert!(combine_free_score(comps, 20.0, false).ranked);
        // n NaN (sukses/gagal bukan angka): confidence & skor NaN,
        // tidak ranked — persis aritmetika JS.
        let r = combine_free_score(comps, f64::NAN, false);
        assert!(r.confidence.is_nan());
        assert!(r.score.unwrap().is_nan());
        assert!(!r.ranked);
        // Komponen NaN yang "ada" (bukan null) meracuni raw/skor,
        // sama seperti JS: NaN !== null jadi tetap berbobot.
        let r = combine_free_score(
            [Some(f64::NAN), None, None, Some(1.0), None],
            100.0,
            false,
        );
        assert!(r.raw.unwrap().is_nan());
        assert!(r.score.unwrap().is_nan());
        assert!(r.ranked);
    }
}
