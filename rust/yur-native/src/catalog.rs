//! R2 unit 4 — urutan katalog free-pool (`comparePoolOrder` di
//! open-sse/services/freePool/catalog.js), sebagai sort batch:
//! satu penyeberangan napi untuk seluruh daftar, mengembalikan
//! indeks terurut. Perbandingan tunggal tetap JS (biaya napi per
//! perbandingan tidak terbayar).
//!
//! Normalisasi JS di wrapper: `sizeOrders` = hasil lookup SIZE_ORDER
//! persis seperti aslinya (termasuk NaN bila sizeLabel menabrak
//! properti warisan Object seperti "constructor"), `speedRanks` =
//! speedRank bila number selain itu 9999. Komparator yang
//! menghasilkan NaN diperlakukan sort JS sebagai +0 (sama, berhenti
//! di kriteria itu) — ditiru di sini. String dibandingkan per code
//! unit UTF-16 seperti `<` JS. Sort stabil seperti Array.sort.

use std::cmp::Ordering;

use crate::js::cmp_utf16;

fn diff_order(diff: f64) -> Option<Ordering> {
    if diff.is_nan() {
        Some(Ordering::Equal) // komparator NaN = +0 di sort JS
    } else if diff != 0.0 {
        Some(if diff < 0.0 { Ordering::Less } else { Ordering::Greater })
    } else {
        None // lanjut kriteria berikutnya
    }
}

/// Indeks `0..len` terurut menurut comparePoolOrder. Panjang keempat
/// array sama (wrapper yang menjamin); yang terpendek yang dipakai
/// bila tidak, supaya tidak pernah panic menyeberangi napi.
pub fn sort_pool_order(
    size_orders: &[f64],
    speed_ranks: &[f64],
    providers: &[String],
    model_ids: &[String],
) -> Vec<u32> {
    let len = size_orders
        .len()
        .min(speed_ranks.len())
        .min(providers.len())
        .min(model_ids.len());
    let mut indices: Vec<u32> = (0..len as u32).collect();
    indices.sort_by(|&a, &b| {
        let (a, b) = (a as usize, b as usize);
        if let Some(ord) = diff_order(size_orders[a] - size_orders[b]) {
            return ord;
        }
        if let Some(ord) = diff_order(speed_ranks[a] - speed_ranks[b]) {
            return ord;
        }
        match cmp_utf16(&providers[a], &providers[b]) {
            Ordering::Equal => cmp_utf16(&model_ids[a], &model_ids[b]),
            ord => ord,
        }
    });
    indices
}

#[cfg(test)]
mod tests {
    use super::*;

    fn strings(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn pool_order_size_speed_name() {
        // Frontier(0) dulu, lalu Large(1) speed tercepat, Small(3).
        let idx = sort_pool_order(
            &[3.0, 1.0, 0.0, 1.0],
            &[1.0, 5.0, 9.0, 2.0],
            &strings(&["p", "p", "p", "p"]),
            &strings(&["a", "b", "c", "d"]),
        );
        assert_eq!(idx, vec![2, 3, 1, 0]);
    }

    #[test]
    fn pool_order_nan_comparator_is_equal() {
        // sizeOrder NaN (sizeLabel "constructor"): pasangan dianggap
        // sama, urutan stabil dipertahankan, kriteria lain tidak dilihat.
        let idx = sort_pool_order(
            &[f64::NAN, 0.0],
            &[9999.0, 1.0],
            &strings(&["z", "a"]),
            &strings(&["z", "a"]),
        );
        assert_eq!(idx, vec![0, 1]);
    }

    #[test]
    fn pool_order_utf16_string_compare() {
        // Astral < U+E000 dalam UTF-16.
        let idx = sort_pool_order(
            &[4.0, 4.0],
            &[9999.0, 9999.0],
            &strings(&["\u{E000}", "\u{1F600}"]),
            &strings(&["a", "a"]),
        );
        assert_eq!(idx, vec![1, 0]);
    }
}
