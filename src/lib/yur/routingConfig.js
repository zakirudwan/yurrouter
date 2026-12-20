// YurRouter Fase 7 — konfigurasi Smart + Colorful Routing.
//
// Semua setelan hidup di kv scope "yur" (kunci `routing:config`) supaya
// pemilik bisa mengubahnya dari dashboard tanpa deploy ulang. Nilai default
// di bawah ini adalah cold start (review Claude: aturan = cold start, lalu
// dikalibrasi dari log + shadow mode) — bukan angka yang diklaim akurat.

import { yurKv } from "@/lib/db/index.js";
import {
  applyRoutingConfigPatch,
  defaultRoutingConfig,
  mergeRoutingConfig,
} from "./configFallbackNative.js";

export const ROUTING_CONFIG_KEY = "routing:config";

export const DEFAULT_HEAVY_KEYWORDS = [
  "full stack", "full-stack", "aplikasi", "arsitektur", "refactor",
  "dari nol", "ui/ux", "database", "deploy", "sistem", "microservice",
  "arsitektur sistem", "desain sistem",
];

export const DEFAULT_LIGHT_KEYWORDS = [
  "betulin", "perbaiki", "typo", "rapihin", "jelasin", "tambahin dikit",
  "format", "rangkum", "terjemah", "eja", "apa itu", "siapa",
];

export const DEFAULT_CONFIG = {
  // Ambang skor 0-100 -> tingkat (bisa diubah pemilik dari dashboard).
  lightMax: 40,
  heavyMin: 70,
  // Keyword (bisa diedit pemilik). Cocok substring, case-insensitive.
  heavyKeywords: DEFAULT_HEAVY_KEYWORDS,
  lightKeywords: DEFAULT_LIGHT_KEYWORDS,
  // Shadow mode: rekam apa yang AKAN dipilih smart routing vs yang
  // benar-benar jalan — SEBELUM ambang disetel (saran penutup Claude).
  // Default ON: logging dulu, kalibrasi belakangan.
  shadowMode: true,
  // Eskalasi: maks naik tingkat setelah pilihan awal (maks 2x, plan v3.8).
  maxEscalations: 2,
  // Pagu percobaan per request (termasuk geser menyamping).
  maxAttempts: 6,
  // Geser menyamping: maks model setingkat yang dicoba sebelum naik tingkat.
  maxSidewaysPerTier: 2,
  // Budget: cap per request + per API key per bulan (micro-USD).
  // $0.50/request (sama dengan default Compare Fase 6), $10/key/bulan.
  perRequestBudgetMicroUsd: 500_000,
  monthlyBudgetMicroUsd: 10_000_000,
  monthlyWarnRatio: 0.8,
  // Batas power maksimum per API key (hash sha256 key -> power 1-10).
  // Key yang tidak ada di sini tidak dibatasi.
  keyMaxPower: {},
  // Tingkat default per API key (hash -> 'light' | 'medium' | 'heavy').
  keyDefaultTier: {},
  // Level capability minimum agar model dianggap menutup kebutuhan (1-10).
  capabilityMinLevel: 5,
  // Resep job (colorful routing) — bisa diedit pemilik dari dashboard.
  recipes: {
    "remotion-tts": {
      label: "Remotion + TTS",
      description: "Narasi TTS dulu (durasi audio menentukan timing kode), lalu kode Remotion.",
      steps: [
        {
          id: "tts",
          capability: "tts",
          role: "narasi",
          promptTemplate: "Bacakan narasi berikut dengan suara natural, kecepatan sedang:\n\n{{prompt}}",
          outputType: "audio",
          validate: "duration",
          maxRetries: 2,
        },
        {
          id: "code",
          capability: "coding",
          role: "kode remotion",
          dependsOn: ["tts"],
          promptTemplate: "Buatkan kode Remotion (React + TypeScript, Composition 720x1280, 30fps) untuk video berdurasi {{audioDurationSec}} detik dengan narasi berikut. Narasi sudah direkam sebagai audio {{audioDurationSec}} detik — timing scene HARUS mengikuti durasi itu. Kembalikan HANYA kode, tanpa penjelasan.\n\nNarasi:\n{{prompt}}",
          outputType: "code",
          validate: "remotion",
          maxRetries: 2,
        },
      ],
    },
  },
  // Model tambahan di luar katalog free (mis. model berbayar/Antigravity)
  // yang ikut tangga: { provider, model, power, capabilities[], contextWindow, costIn, costOut }.
  ladderExtra: [],
  // Override power per "provider/model" (menang atas katalog).
  powerOverrides: {},
  // ── YurRouter Fase C (item 21) — auto-promote pemenang combo ─────────
  // Pemenang combo (sukses terbanyak 24 jam, margin + cooldown — lihat
  // autoPromote.js) naik ke posisi #1: power-nya didongkrak ke puncak
  // tingkatnya di namespace TERPISAH `powerOverridesAuto` supaya tidak
  // bentrok dengan powerOverrides manual pemilik (manual selalu menang).
  // Nilai: { power, source: "auto-promote", combo, promotedAt, wins,
  //   reason }. Boost kedaluwarsa setelah autoPromoteTtlMs.
  // Default MATI (flag) — pemilik menyalakan dari dashboard Routing.
  autoPromoteEnabled: false,
  // Margin sukses minimal pemenang atas #1 saat ini (hysteresis anti-flapping).
  autoPromoteMinWins: 3,
  // Sampel minimal pemenang dalam 24 jam + rasio sukses minimal.
  autoPromoteMinRequests: 5,
  autoPromoteMinSuccessRate: 0.9,
  // Jeda minimal antar promosi untuk combo yang sama.
  autoPromoteCooldownMs: 3600_000,
  // Umur maksimal satu boost sebelum kedaluwarsa (lalu dievaluasi ulang).
  autoPromoteTtlMs: 24 * 3600_000,
  // Namespace promosi otomatis (dipisah dari powerOverrides manual).
  powerOverridesAuto: {},
  // ── YurRouter Fase C (item 24) — registry strategi routing ──────────
  // Strategi combo aktif secara bawaan (seperti OmniRoute: memilih
  // strategi di combo langsung memakainya, tanpa flag di tempat lain).
  // Flag di Routing hanya kill-switch jalur auto/smart; pilihan
  // eksplisit per combo selalu jalan (lihat strategies.js).
  strategiesEnabled: {
    p2c: true,
    "least-used": true,
    "cost-optimized": true,
    "reset-aware": true,
    "expiry-first": true,
    headroom: true,
    "quota-weighted": true,
    "quota-share": true,
  },
  // Strategi yang dipakai jalur auto/smart di DALAM tiap tingkat tangga
  // (buildTierGroups). Hanya smart-ladder (default), cost-optimized,
  // least-used, headroom yang berlaku di jalur smart; strategi kuota +
  // p2c hanya untuk combo. smartStrategy yang menunjuk strategi baru
  // yang flag-nya mati → fallback ke smart-ladder (fail-open).
  smartStrategy: "smart-ladder",
  // Opt-in pemilik: bila true, pemilihan OTOMATIS boleh memakai provider
  // excludedFromAuto (mis. Antigravity — satu-satunya koneksi yang jalan
  // di preview ini). Anggota combo TIDAK terpengaruh (pemilik memilih).
  allowExcludedFromAuto: false,
  // ── YurRouter Fase C (item 25) — varian auto-routing + intent ──────
  // Preset menulis routing:config YANG SAMA (lihat routingPresets.js) —
  // bukan sistem config kedua. Master flag default MATI: sebelum
  // pemilik menyalakan, preset/intent/subscription-first tidak jalan.
  routingPreset: "smart",
  routingVariantsEnabled: false,
  intentClassifierEnabled: false,
  subscriptionFirstEnabled: false,
  // Offline (preset offline): hanya model lokal/node di tangga. Tanpa
  // provider lokal yang terhubung, auto/smart mengembalikan 503 (tanpa
  // fail-open ke cloud — itu gunanya offline).
  offlineOnly: false,
  // ── YurRouter Fase C (item 28+30) — aturan routing per key ──────────
  // Bila MATI (default): hanya allow-list lama + keyMaxPower/
  // keyDefaultTier config yang berlaku (perilaku lama persis). Bila
  // MENYALA: aturan baru (templat + routingRules key) ditegakkan —
  // allow combo/model, batas tier/power, default tier.
  keyRoutingRulesEnabled: false,
  // ── YurRouter Fase 8 ───────────────────────────────────────────────────
  // Penilai zona abu-abu: panggil model kecil termurah bila skor aturan
  // dalam ±judgeGrayHalfWidth dari ambang. Hasil di-cache per hash fitur
  // prompt + TTL (BUKAN per sesi — lihat judge.js untuk alasannya).
  judgeEnabled: true,
  judgeGrayHalfWidth: 7,
  judgeCacheTtlMs: 30 * 60 * 1000,
  // Model judge eksplisit ("provider/model"); null = termurah di tingkat ringan.
  judgeModel: null,
  // Sampling acak di traffic nyata: ~1 dari 100 request sukses diprobe
  // ringan. Kill-switch: samplingEnabled=false (atau samplingRate=0).
  samplingEnabled: true,
  samplingRate: 0.01,
  // Scan2/4: request langsung ke model PALSU/karantina ditolak 403
  // model_masking_quarantine; pemilik bisa membuka eksplisit di sini.
  // Probe/scan internal selalu bypass (itu cara memverifikasi ulang).
  allowMaskedDirect: false,
  // ── YurRouter Fase D (item 29) — eval kualitas model berkala ───────
  // HANYA manual (tombol "Jalankan eval" di halaman Evals) — TIDAK
  // disambungkan ke scanSchedule auto-tick. Default MATI supaya tidak
  // ada pembakaran kuota tanpa keputusan pemilik.
  evalEnabled: false,
  // Batas token per run eval (estimasi 120 token/soal; 6 soal ≈ 720).
  evalBudgetTokens: 2000,
  // Jumlah soal per eval (rotasi dari pool 18 soal benchmark).
  evalMaxQuestions: 6,
  // Auto-tune ambang: "suggest" (hanya usulkan) atau "apply" (terapkan
  // otomatis, maks 1 aturan per run, langkah maks 5, butuh N sampel).
  autoTuneMode: "suggest",
  autoTuneMinSamples: 50,
  autoTuneMaxStep: 5,
  // Eskalasi dinamis di tengah sesi: konteks (total karakter) melewati
  // ambang ini → sesi naik satu tingkat (naik gampang, turun susah).
  midSessionLightChars: 12000,
  midSessionMediumChars: 30000,
  // Scan berkala: ringan tiap 7 hari, penuh tiap 30 hari (per model aktif).
  scanLightIntervalDays: 7,
  scanFullIntervalDays: 30,
  // ── YurRouter Fase F (item 32) — chaos mode (tes rusak sengaja) ────
  // Master switch, default MATI. Menyala saja TIDAK mengaktifkan chaos
  // untuk traffic apa pun — aktivasi harus spesifik per combo
  // (settings.comboStrategies[nama].chaosMode) dan/atau per key
  // (routingRules.chaosMode). Lihat src/lib/yur/chaos.js.
  chaosEnabled: false,
  // ── YurRouter Fase F (item 34) — kompresi konteks minimal ──────────
  // Default MATI. Lossless/eksplisit saja (lite/dedup/trim — lihat
  // contextCompression.js): system prompt + 4 pesan terakhir tidak pernah
  // disentuh, supaya prefix cache provider untuk konteks terbaru aman.
  contextCompressionEnabled: false,
  contextCompressionMode: "lite",
};

// Merge/apply lewat configFallbackNative (default fallback JS
// identik perilaku; Rust cf* hanya bila opt-in
// YUR_NATIVE_CONFIG=1). DEFAULT_CONFIG di atas tetap sumber kebenaran yang
// diekspor — salinan di configFallbackNative dijaga tes paritas
// (native-config-fallback.test.js) agar tidak drift.
export async function getRoutingConfig() {
  try {
    const stored = await yurKv.get(ROUTING_CONFIG_KEY, null);
    // Merge dangkal per kunci supaya kunci baru di default tetap muncul
    // walau config lama sudah tersimpan; stored bukan objek → default.
    return mergeRoutingConfig(stored);
  } catch {
    return defaultRoutingConfig();
  }
}

export async function saveRoutingConfig(patch) {
  const current = await getRoutingConfig();
  const next = applyRoutingConfigPatch(current, patch);
  await yurKv.set(ROUTING_CONFIG_KEY, next);
  return next;
}
