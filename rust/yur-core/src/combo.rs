//! Combo rotation. Mirror combo.js getRotatedModels (round-robin + sticky).
use std::collections::HashMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Strategy {
    Fallback,
    RoundRobin,
}

#[derive(Debug, Clone, Copy, Default)]
struct RotationState {
    index: usize,
    consecutive_use_count: u32,
}

#[derive(Debug, Default)]
pub struct ComboRotation {
    state: HashMap<String, RotationState>,
}

pub fn normalize_sticky_limit(sticky_limit: Option<&str>) -> u32 {
    // JS Number.parseInt(x,10); finite && >0 ? parsed : 1
    match sticky_limit.and_then(|s| {
        let t = s.trim_start();
        let mut end = 0;
        for (i, c) in t.char_indices() {
            if c.is_ascii_digit() || (i == 0 && (c == '-' || c == '+')) {
                end = i + c.len_utf8();
            } else {
                break;
            }
        }
        if end == 0 {
            None
        } else {
            t[..end].parse::<i64>().ok()
        }
    }) {
        Some(n) if n > 0 => n.min(u32::MAX as i64) as u32,
        _ => 1,
    }
}

impl ComboRotation {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn reset(&mut self, combo_name: Option<&str>) {
        match combo_name {
            Some(name) => {
                self.state.remove(name);
            }
            None => self.state.clear(),
        }
    }

    /// JS getRotatedModels. sticky_limit as string mirrors JS parseInt path.
    pub fn rotated_models(
        &mut self,
        models: &[String],
        combo_name: Option<&str>,
        strategy: Strategy,
        sticky_limit: Option<&str>,
    ) -> Vec<String> {
        if models.len() <= 1 || strategy != Strategy::RoundRobin {
            return models.to_vec();
        }
        let key = match combo_name {
            Some(n) if !n.is_empty() => n.to_string(),
            _ => "__default__".to_string(),
        };
        let limit = normalize_sticky_limit(sticky_limit);
        let state = self.state.get(&key).copied().unwrap_or_default();
        let current_index = state.index % models.len();
        let mut rotated: Vec<String> = models[current_index..].to_vec();
        rotated.extend_from_slice(&models[..current_index]);
        let next_use = state.consecutive_use_count + 1;
        if next_use >= limit {
            self.state.insert(
                key,
                RotationState {
                    index: (current_index + 1) % models.len(),
                    consecutive_use_count: 0,
                },
            );
        } else {
            self.state.insert(
                key,
                RotationState {
                    index: current_index,
                    consecutive_use_count: next_use,
                },
            );
        }
        rotated
    }
}

/// JS getComboModelsFromData: provider/model format is never a combo.
pub fn combo_models_from_data<'a>(
    model_str: &str,
    combos: &'a [(String, Vec<String>)],
) -> Option<&'a [String]> {
    if model_str.contains('/') {
        return None;
    }
    combos
        .iter()
        .find(|(name, _)| name == model_str)
        .and_then(|(_, models)| {
            if models.is_empty() {
                None
            } else {
                Some(models.as_slice())
            }
        })
}
