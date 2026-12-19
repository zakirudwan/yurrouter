//! R5 — mesin XP/level `gamificationXp.js` (sistem OmniRoute
//! cc595e50, MIT — LICENSE-OMNIROUTE; angka tidak diubah).
//! Tabel XP_REWARDS + koersi bukan-angka tetap JS; wrapper
//! native.js hanya mendelegasikan angka.

/// `Number.MAX_SAFE_INTEGER` JS.
pub const MAX_SAFE_INTEGER: f64 = 9007199254740991.0;

/// XP delta naik ke level ini: `floor(100*level^1.5)`, 0 bila
/// level <= 1 (NaN -> NaN, persis JS).
pub fn xp_for_level(level: f64) -> f64 {
    // level*sqrt(level), bukan powf: pow beda 1 ulp antar
    // implementasi (V8 Node22 vs Rust di level raksasa),
    // sqrt IEEE persis sama dengan JS. Identik <= 100000.
    if level <= 1.0 { 0.0 } else { (100.0 * level * level.sqrt()).floor() }
}

/// XP kumulatif mencapai level ini (jumlah delta 2..=level;
/// level pecahan berhenti di bulat terakhir <= level).
pub fn cumulative_xp_for_level(level: f64) -> f64 {
    if level <= 1.0 {
        return 0.0;
    }
    let (mut total, mut i) = (0.0, 2.0);
    while i <= level {
        total += xp_for_level(i);
        i += 1.0;
    }
    total
}

/// Level dari total XP: estimasi kurva invers direkonsiliasi
/// ke ambang kumulatif persis. Tidak finite/<=0 -> 1.
pub fn calculate_level(total_xp: f64) -> f64 {
    if !total_xp.is_finite() || total_xp <= 0.0 {
        return 1.0;
    }
    let bounded = total_xp.min(MAX_SAFE_INTEGER);
    let mut level = ((bounded * 2.5) / 100.0).powf(0.4).floor().max(1.0);
    while level > 1.0 && cumulative_xp_for_level(level) > bounded {
        level -= 1.0;
    }
    while cumulative_xp_for_level(level + 1.0) <= bounded {
        level += 1.0;
    }
    level
}

/// XP tersisa ke level berikut; tidak finite mulai 0, negatif
/// finite mempertahankan utang XP.
pub fn xp_to_next_level(total_xp: f64) -> f64 {
    let bounded = if total_xp.is_finite() {
        total_xp.min(MAX_SAFE_INTEGER)
    } else {
        0.0
    };
    cumulative_xp_for_level(calculate_level(bounded) + 1.0) - bounded
}

/// Judul level (ambang 11/26/51/76; NaN -> Beginner).
pub fn level_title(level: f64) -> &'static str {
    if level >= 76.0 { "Legend" }
    else if level >= 51.0 { "Master" }
    else if level >= 26.0 { "Expert" }
    else if level >= 11.0 { "Explorer" }
    else { "Beginner" }
}

/// Tier lencana (ambang sama dengan judul).
pub fn level_tier(level: f64) -> &'static str {
    if level >= 76.0 { "diamond" }
    else if level >= 51.0 { "platinum" }
    else if level >= 26.0 { "gold" }
    else if level >= 11.0 { "silver" }
    else { "bronze" }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn xp_curve_golden_values_from_js() {
        for (level, delta, cumulative) in [
            (1.0, 0.0, 0.0), (2.0, 282.0, 282.0), (3.0, 519.0, 801.0),
            (10.0, 3162.0, 14164.0), (11.0, 3648.0, 17812.0),
            (50.0, 35355.0, 724749.0), (76.0, 66255.0, 2047260.0),
            (100.0, 100000.0, 4049979.0),
        ] {
            assert_eq!(xp_for_level(level), delta, "delta {level}");
            assert_eq!(cumulative_xp_for_level(level), cumulative, "cum {level}");
        }
        assert_eq!(xp_for_level(0.0), 0.0);
        assert!(xp_for_level(f64::NAN).is_nan());
        assert_eq!(xp_for_level(f64::INFINITY), f64::INFINITY);
        assert_eq!(xp_for_level(2.5), 395.0);
        assert_eq!(cumulative_xp_for_level(2.5), 282.0);
        assert_eq!(cumulative_xp_for_level(f64::NAN), 0.0);
    }

    #[test]
    fn calculate_level_thresholds() {
        for (total, level) in [(0.0, 1.0), (-100.0, 1.0), (281.0, 1.0), (282.0, 2.0),
            (14163.0, 9.0), (14164.0, 10.0), (5000.0, 6.0), (100000.0, 22.0)] {
            assert_eq!(calculate_level(total), level, "total {total}");
        }
        assert_eq!(calculate_level(f64::NAN), 1.0);
        assert_eq!(calculate_level(f64::INFINITY), 1.0);
        for level in [2.0, 5.0, 11.0, 26.0, 51.0, 76.0, 100.0] {
            assert_eq!(calculate_level(cumulative_xp_for_level(level)), level);
            assert_eq!(calculate_level(cumulative_xp_for_level(level) - 1.0), level - 1.0);
        }
    }

    #[test]
    fn xp_to_next_and_titles() {
        for (total, next) in [(0.0, 282.0), (282.0, 519.0), (283.0, 518.0),
            (5000.0, 1040.0), (100000.0, 6943.0), (-100.0, 382.0)] {
            assert_eq!(xp_to_next_level(total), next, "total {total}");
        }
        assert_eq!(xp_to_next_level(f64::NAN), 282.0);
        assert_eq!(xp_to_next_level(f64::INFINITY), 282.0);
        for (level, title, tier) in [
            (10.0, "Beginner", "bronze"), (11.0, "Explorer", "silver"),
            (25.0, "Explorer", "silver"), (26.0, "Expert", "gold"),
            (50.0, "Expert", "gold"), (51.0, "Master", "platinum"),
            (75.0, "Master", "platinum"), (76.0, "Legend", "diamond"),
        ] {
            assert_eq!(level_title(level), title);
            assert_eq!(level_tier(level), tier);
        }
        assert_eq!(level_title(f64::NAN), "Beginner");
        assert_eq!(level_tier(f64::NAN), "bronze");
    }
}
