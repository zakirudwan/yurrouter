// YurRouter Fase F (item 32) — Chaos mode: skenario rusak sengaja buat
// tes ketahanan/fallback.
//
// Modul ini MURNI + DETERMINISTIK (input sama → output sama; tanpa
// waktu/acakan, kecuali delay `slow` yang eksplisit). Modul ini TIDAK
// memanggil upstream, TIDAK menulis/menghapus data, TIDAK mengubah key,
// dan TIDAK menyentuh billing/kuota nyata — skenario hanya membangun
// respons sintetis; pencatatan dilakukan pemanggil (hook di
// src/sse/handlers/chat.js) dengan source='chaos' supaya terpisah dari
// traffic asli.
//
// Skenario:
//   timeout    — langsung gagal 504 seperti upstream timeout (TANPA
//                 menunggu — hemat waktu tes; bedakan dari `slow`).
//   error-500  — langsung gagal 500 seperti upstream error.
//   slow       — TUNGGU CHAOS_SLOW_DELAY_MS (default 3000 ms) lalu gagal
//                 504. Perilaku yang dipilih: tunda lalu GAGAL (bukan
//                 berhasil lambat) — supaya tes fallback/timeout client
//                 deterministik; respons lambat-yang-berhasil tidak
//                 diuji di sini.
//   garbage    — 200 dengan body MALFORMED (JSON tidak valid) seperti
//                 upstream yang mengembalikan respons rusak.
//
// ATURAN AKTIVASI (dijaga resolveChaos, diuji di
// tests/unit/yur-chaos.test.js):
//   1. `chaosEnabled` global di routing:config adalah MASTER SWITCH
//      (default false). Bila mati, chaos TIDAK PERNAH jalan — apa pun
//      setelan combo/key.
//   2. TIDAK ADA cara mengaktifkan chaos global untuk semua traffic:
//      flag global saja (tanpa combo/key) TIDAK mengaktifkan apa pun.
//      Aktivasi harus selalu SPESIFIK: per combo
//      (settings.comboStrategies[nama].chaosMode) dan/atau per key
//      (routingRules.chaosMode, lihat keyRules.js).
//   3. Precedence: per-combo > per-key. Nilai "off" di level mana pun
//      mematikan chaos untuk request itu (combo "off" mengalahkan key).

import { errorResponse } from "open-sse/utils/error.js";

/** Skenario bernama yang tersedia (key -> metadata tampilan). */
export const CHAOS_SCENARIOS = {
  timeout: {
    label: "Timeout",
    description: "Langsung gagal 504 seperti upstream timeout (tanpa menunggu).",
    status: 504,
  },
  "error-500": {
    label: "Error 500",
    description: "Langsung gagal 500 seperti upstream error.",
    status: 500,
  },
  slow: {
    label: "Lambat lalu gagal",
    description: "Tunda beberapa detik lalu gagal 504 (tes timeout client/fallback).",
    status: 504,
  },
  garbage: {
    label: "Respons rusak",
    description: "200 dengan body JSON malformed seperti upstream rusak.",
    status: 200,
  },
};

/** Daftar nama skenario (tanpa "off"). */
export const CHAOS_SCENARIO_NAMES = Object.keys(CHAOS_SCENARIOS);

/** Delay `slow` (ms) — tunda lalu gagal 504. */
export const CHAOS_SLOW_DELAY_MS = 3000;

/** Nilai chaosMode yang berarti "mati" (selain null/undefined). */
export const CHAOS_OFF = "off";

/** Skenario valid atau null bila bukan skenario ("off"/"" / tak dikenal). */
export function normalizeChaosMode(value) {
  if (typeof value !== "string") return null;
  const v = value.trim();
  if (!v || v === CHAOS_OFF) return null;
  return CHAOS_SCENARIOS[v] ? v : null;
}

/**
 * Resolusi setelan chaos efektif.
 * Precedence: per-combo > per-key > (global saja = TIDAK AKTIF).
 * @param {{config?: object|null, comboName?: string|null, comboStrategies?: object|null, keyRules?: object|null}} opts
 * @returns {{active: boolean, scenario: string|null, source: "combo"|"key"|"off"|"disabled"|"none", reason: string}}
 */
export function resolveChaos({ config = null, comboName = null, comboStrategies = null, keyRules = null } = {}) {
  // Master switch global — mati = tidak pernah jalan.
  if (config?.chaosEnabled !== true) {
    return { active: false, scenario: null, source: "disabled", reason: "chaosEnabled global mati (master switch)" };
  }
  const comboValue = comboName ? comboStrategies?.[comboName]?.chaosMode : undefined;
  if (comboValue === CHAOS_OFF) {
    return { active: false, scenario: null, source: "off", reason: `chaos dimatikan untuk combo "${comboName}"` };
  }
  const comboScenario = normalizeChaosMode(comboValue);
  if (comboScenario) {
    return { active: true, scenario: comboScenario, source: "combo", reason: `chaos "${comboScenario}" untuk combo "${comboName}"` };
  }
  const keyValue = keyRules?.chaosMode;
  if (keyValue === CHAOS_OFF) {
    return { active: false, scenario: null, source: "off", reason: "chaos dimatikan untuk key ini" };
  }
  const keyScenario = normalizeChaosMode(keyValue);
  if (keyScenario) {
    return { active: true, scenario: keyScenario, source: "key", reason: `chaos "${keyScenario}" untuk key ini` };
  }
  // Global menyala saja TIDAK mengaktifkan chaos untuk traffic apa pun.
  return { active: false, scenario: null, source: "none", reason: "chaosEnabled menyala tapi tidak ada combo/key yang mengaktifkan skenario" };
}

/** Delay (ms) sebelum respons skenario — hanya `slow` yang menunda. */
export function chaosDelayMs(scenario) {
  return scenario === "slow" ? CHAOS_SLOW_DELAY_MS : 0;
}

/** Pesan error sintetis (selalu dilabeli "chaos" supaya tidak dikira upstream asli). */
export function chaosErrorMessage(scenario) {
  switch (scenario) {
    case "timeout":
      return "Upstream timeout (chaos: timeout) — respons sintetis, upstream tidak dipanggil.";
    case "error-500":
      return "Upstream error 500 (chaos: error-500) — respons sintetis, upstream tidak dipanggil.";
    case "slow":
      return `Upstream lambat (chaos: slow, tunda ${CHAOS_SLOW_DELAY_MS} ms) — respons sintetis, upstream tidak dipanggil.`;
    default:
      return `Chaos scenario "${scenario}" — respons sintetis, upstream tidak dipanggil.`;
  }
}

/**
 * Bangun respons sintetis skenario (murni — tanpa delay; delay `slow`
 * dilakukan pemanggil sebelum memanggil ini supaya bisa di-await).
 * @returns {Response}
 */
export function buildChaosResponse(scenario) {
  const meta = CHAOS_SCENARIOS[scenario];
  if (!meta) return errorResponse(500, chaosErrorMessage(scenario));
  if (scenario === "garbage") {
    // 200 dengan JSON malformed yang disengaja (kurung tak tertutup).
    return new Response('{"choices": [{"message": {"role": "assistant", "content": "CHAOS-GARBAGE', {
      status: 200,
      headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
    });
  }
  return errorResponse(meta.status, chaosErrorMessage(scenario));
}

/** Tidur (dipakai hook untuk skenario `slow`). */
export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
