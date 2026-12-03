//! R5 — matematika murni `likelihood.js`: likelihood-ratio
//! (`combineEvidence`) + kalibrasi ROC (`calibrateRocThreshold`).
//! Objek/gerbang input/saringan ROC tetap JS. Tabel LR cermin
//! TEST_LR + fallback native.js; nilai LR tetap PROVISIONAL.

/// (kunci tes, LR+ saat FAIL, LR- saat PASS), urutan TEST_LR.
pub const TEST_LR: &[(&str, f64, f64)] = &[
    ("benchmark", 8.0, 0.2),
    ("tokenizer", 6.0, 0.25),
    ("identity", 2.0, 0.5),
    ("leak", 10.0, 0.9),
    ("cutoff", 3.0, 0.4),
    ("refusal", 2.5, 0.6),
    ("consistency", 3.0, 0.5),
    ("indonesian", 3.0, 0.5),
];

/// Prior "model yang di-scan itu palsu" sebelum bukti apa pun.
pub const PRIOR_FAKE: f64 = 0.2;

/// `Math.round` JS (setengah ke atas, -0 dipertahankan); sama
fn js_math_round(x: f64) -> f64 {
    let r = (x + 0.5).floor();
    if r == 0.0 && x < 0.0 { -0.0 } else { r }
}

/// Satu kontribusi: indeks entri asal (nama tes disalin wrapper
#[derive(Debug, Clone, PartialEq)]
pub struct Contribution {
    pub index: usize,
    pub result: &'static str,
    pub lr: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct CombinedEvidence {
    pub log_likelihood_ratio: f64,
    pub prior_fake: f64,
    pub posterior_fake: f64,
    pub contributions: Vec<Contribution>,
}

/// Posterior "model ini palsu" dari (lrKey, result) per tes.
pub fn combine_evidence(entries: &[(&str, &str)], prior_fake: f64) -> CombinedEvidence {
    let prior_odds = prior_fake / (1.0 - prior_fake);
    let mut log_lr = 0.0;
    let mut contributions = Vec::new();
    for (index, (lr_key, result)) in entries.iter().enumerate() {
        let Some((_, lr_plus, lr_minus)) = TEST_LR.iter().find(|(k, _, _)| k == lr_key) else {
            continue;
        };
        let (result, lr) = match *result {
            "fail" => ("fail", *lr_plus),
            "pass" => ("pass", *lr_minus),
            _ => continue,
        };
        log_lr += lr.ln();
        contributions.push(Contribution { index, result, lr });
    }
    let posterior_odds = prior_odds * log_lr.exp();
    CombinedEvidence {
        log_likelihood_ratio: js_math_round(log_lr * 100.0) / 100.0,
        prior_fake,
        posterior_fake: js_math_round(
            posterior_odds / (1.0 + posterior_odds) * 1000.0,
        ) / 1000.0,
        contributions,
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct RocCalibration {
    pub threshold: f64,
    pub tpr: f64,
    pub fpr: f64,
    pub youden_j: f64,
    pub auc: f64,
    pub n_fake: usize,
    pub n_genuine: usize,
}

/// Ambang ROC pemaksimal Youden J (prediksi palsu bila skor <
pub fn calibrate_roc_threshold(scores: &[f64], fake: &[bool]) -> Option<RocCalibration> {
    let n_fake = fake.iter().filter(|f| **f).count();
    let n_genuine = scores.len() - n_fake;
    if n_fake == 0 || n_genuine == 0 {
        return None;
    }
    // Skor unik (Set JS SameValueZero: NaN=NaN, -0=+0), naik.
    let mut thresholds: Vec<f64> = Vec::new();
    for score in scores {
        if !thresholds.iter().any(|t| t == score || (t.is_nan() && score.is_nan())) {
            thresholds.push(*score);
        }
    }
    thresholds.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    // Kandidat: skor unik + ujung 0/100 (duplikat dipertahankan).
    let mut candidates = vec![0.0];
    candidates.extend_from_slice(&thresholds);
    candidates.push(100.0);

    let mut best: Option<RocCalibration> = None;
    let mut roc_points: Vec<(f64, f64)> = Vec::with_capacity(candidates.len());
    for th in candidates {
        let count = |want_fake: bool| {
            scores.iter().zip(fake).filter(|(s, f)| **f == want_fake && **s < th).count()
        };
        let tpr = count(true) as f64 / n_fake as f64;
        let fpr = count(false) as f64 / n_genuine as f64;
        roc_points.push((fpr, tpr));
        let j = tpr - fpr;
        // Persis JS: j mentah vs youdenJ TERBULAT tersimpan;
        // tie dimenangkan ambang lebih besar.
        let wins = best.as_ref().is_none_or(|b| j > b.youden_j || (j == b.youden_j && th > b.threshold));
        if wins {
            best = Some(RocCalibration {
                threshold: th,
                tpr: js_math_round(tpr * 1000.0) / 1000.0,
                fpr: js_math_round(fpr * 1000.0) / 1000.0,
                youden_j: js_math_round(j * 1000.0) / 1000.0,
                auc: 0.0,
                n_fake,
                n_genuine,
            });
        }
    }
    roc_points.sort_by(|a, b| {
        a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal))
    });
    let mut auc = 0.0;
    for i in 1..roc_points.len() {
        auc += (roc_points[i].0 - roc_points[i - 1].0)
            * (roc_points[i].1 + roc_points[i - 1].1) / 2.0;
    }
    // Math.max(0, Math.min(1, auc)) menyebarkan NaN.
    let clamped = if auc.is_nan() { f64::NAN } else { auc.clamp(0.0, 1.0) };
    let mut best = best.expect("kandidat selalu ada (0 dan 100)");
    best.auc = js_math_round(clamped * 1000.0) / 1000.0;
    Some(best)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn approx(a: f64, b: f64) {
        assert!((a - b).abs() < 1e-12, "{a} != {b}");
    }

    #[test]
    fn combine_golden_values_from_js() {
        let r = combine_evidence(
            &[("benchmark", "fail"), ("tokenizer", "pass"), ("leak", "inconclusive"), ("", "fail")],
            PRIOR_FAKE,
        );
        approx(r.log_likelihood_ratio, 0.69);
        approx(r.posterior_fake, 0.333);
        assert_eq!(r.contributions.len(), 2);
        assert_eq!((r.contributions[0].index, r.contributions[0].lr), (0, 8.0));
        assert_eq!((r.contributions[1].index, r.contributions[1].lr), (1, 0.25));
        // Tanpa bukti posterior = prior; bocoran gagal prior 0,5 -> 0,909.
        let r = combine_evidence(&[], PRIOR_FAKE);
        assert_eq!(r.log_likelihood_ratio, 0.0);
        approx(r.posterior_fake, 0.2);
        let r = combine_evidence(&[("leak", "fail")], 0.5);
        approx(r.log_likelihood_ratio, 2.3);
        approx(r.posterior_fake, 0.909);
    }

    #[test]
    fn combine_all_keys_and_skips() {
        for (key, plus, minus) in TEST_LR {
            assert_eq!(combine_evidence(&[(key, "fail")], PRIOR_FAKE).contributions[0].lr, *plus);
            assert_eq!(combine_evidence(&[(key, "pass")], PRIOR_FAKE).contributions[0].lr, *minus);
        }
        let r = combine_evidence(
            &[("tak-ada", "fail"), ("benchmark", "inconclusive"), ("benchmark", "FAIL")],
            PRIOR_FAKE,
        );
        assert!(r.contributions.is_empty());
        let all = |result| {
            let e: Vec<(&str, &str)> = TEST_LR.iter().map(|(k, _, _)| (*k, result)).collect();
            combine_evidence(&e, PRIOR_FAKE)
        };
        assert!(all("pass").posterior_fake < 0.01);
        assert!(all("fail").posterior_fake > 0.99);
    }

    #[test]
    fn combine_prior_edges_match_js() {
        assert_eq!(combine_evidence(&[("leak", "fail")], 0.0).posterior_fake, 0.0);
        // Prior 1: odds tak hingga, Inf/Inf = NaN seperti JS.
        assert!(combine_evidence(&[("leak", "fail")], 1.0).posterior_fake.is_nan());
        let r = combine_evidence(&[("benchmark", "fail")], f64::NAN);
        assert!(r.posterior_fake.is_nan());
        approx(r.log_likelihood_ratio, 2.08);
        approx(combine_evidence(&[("leak", "pass")], PRIOR_FAKE).log_likelihood_ratio, -0.11);
    }

    #[test]
    fn roc_perfect_and_tie_golden() {
        // Palsu 10..55, asli 60..96: ambang 60 memisahkan sempurna.
        let mut scores: Vec<f64> = (0..10).map(|i| 10.0 + 5.0 * i as f64).collect();
        let mut fake = vec![true; 10];
        scores.extend((0..10).map(|i| 60.0 + 4.0 * i as f64));
        fake.extend(vec![false; 10]);
        let r = calibrate_roc_threshold(&scores, &fake).unwrap();
        assert_eq!((r.threshold, r.tpr, r.fpr, r.youden_j, r.auc), (60.0, 1.0, 0.0, 1.0, 1.0));
        assert_eq!((r.n_fake, r.n_genuine), (10, 10));
        // Golden JS: tie J=0 dimenangkan ambang terbesar, AUC 0,125.
        let r = calibrate_roc_threshold(&[90.0, 10.0, 50.0, 50.0], &[true, false, true, false]).unwrap();
        assert_eq!((r.threshold, r.tpr, r.fpr, r.youden_j), (100.0, 1.0, 1.0, 0.0));
        approx(r.auc, 0.125);
    }

    #[test]
    fn roc_requires_both_classes_and_degenerate() {
        assert_eq!(calibrate_roc_threshold(&[], &[]), None);
        assert_eq!(calibrate_roc_threshold(&[90.0, 80.0], &[false, false]), None);
        assert_eq!(calibrate_roc_threshold(&[10.0], &[true]), None);
        // Semua titik ROC ber-FPR 0: trapesium JS memberi AUC 0.
        let r = calibrate_roc_threshold(&[0.0, 100.0], &[true, false]).unwrap();
        assert_eq!((r.threshold, r.tpr, r.fpr, r.auc), (100.0, 1.0, 0.0, 0.0));
        let r = calibrate_roc_threshold(&[f64::NAN, 10.0], &[true, false]).unwrap();
        assert_eq!(r.tpr, 0.0);
        let r = calibrate_roc_threshold(&[10.0, f64::INFINITY], &[true, false]).unwrap();
        assert_eq!((r.tpr, r.fpr), (1.0, 0.0));
        let r = calibrate_roc_threshold(&[-5.5, 3.25], &[true, false]).unwrap();
        assert_eq!((r.threshold, r.auc), (3.25, 1.0));
    }
}
