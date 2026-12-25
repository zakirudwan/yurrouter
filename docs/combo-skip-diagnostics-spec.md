# Spec batch: diagnostik target combo yang dilewati (skipped targets)

Tanggal: 25 Desember 2026
Status: diadopsi (diadaptasi dari OmniRoute `0142b3e6`)
Referensi upstream: `open-sse/services/combo/decisionTrace.ts`,
`open-sse/utils/error.ts` (`ComboDiagnostics`, `sanitizeComboDiagnostics`,
`errorResponseWithComboDiagnostics`), tes
`tests/unit/combo/combo-skipped-targets-summary.test.ts` dan
`tests/unit/combo/combo-skip-diagnostics-22694.test.ts` (MIT License,
Copyright (c) 2026 Cheaper Inference - Diego Souza; lihat
`LICENSE-OMNIROUTE`).

## Masalah

Di YurRouter, anggota combo bisa sudah dibuang SEBELUM dispatch:

- `filterMaskedMembers` (`src/sse/handlers/chat.js`) — anggota terkarantina
  masking (palsu).
- `filterUnhealthyModels` (`src/lib/yur/modelHealth.js`) — anggota yang sedang
  tidak sehat (mati / kuota habis / auth gagal / rate limit segar).
- `filterModelsByKeyRules` (`src/sse/handlers/chat.js`) — anggota di luar
  aturan key (`maxPower` / `allowTiers`).

Bila sisa anggota gagal, respons error combo hanya membawa pesan upstream
terakhir (atau `All combo models unavailable`). Tidak ada catatan terstruktur
yang menyebut anggota mana yang dilewati dan alasannya, sehingga operator tidak
bisa membedakan "semua kandidat dicoba lalu gagal" dari "kandidat bagus
dibuang sebelum dispatch". Upstream OmniRoute memperbaiki ini dengan jejak
keputusan combo (`decisionTrace`) + diagnostik tersanitasi di body error
(#10681, #12659, #14068, #22694).

## Bentuk di YurRouter

1. Modul baru `open-sse/services/comboDecisionTrace.js`:
   - `COMBO_SKIP_REASONS` — allowlist alasan skip. Alasan OmniRoute yang
     relevan dipertahankan (`availability`, `model_not_in_catalog`,
     `circuit_open`, `provider_cooldown`, `persisted_cooldown`,
     `request_exhaustion`, `model_lockout`, `quota_cutoff`, `context_window`,
     `context_requirements`, `credential_gate`, `concurrency_cap`,
     `admission_lane`, `predictive_ttft`, `auto_resilience_filter`,
     `auto_strict_zero_cost`, `auto_constraint_filter`,
     `below_probability_floor`, `dominated`, `low_confidence`,
     `jev_unavailable`, `cliproxy_management_health`) ditambah alasan khas
     YurRouter: `key_rule` (aturan key `maxPower`/`allowTiers`) dan
     `masking_quarantine` (karantina masking palsu).
   - `startComboTrace(invocationId, { strategy, comboName })`,
     `recordComboDecision(invocationId, { step, target, decision, reason, detail })`,
     `getComboTrace`, `finishComboTrace`, `finalizeComboTrace`,
     `resetComboTraceStore`, `createComboInvocationId`,
     `summarizeSkippedTargets(trace)`, `isComboSkipReason(reason)`.
   - Keputusan: `dispatched`, `skipped_before_dispatch`, `not_reached`.
   - Store in-memory terbatas: TTL 30 menit, maksimum 2000 trace, maksimum 512
     event per trace (`truncated: true` bila cap tercapai).
   - Alasan di luar allowlist dibuang (keputusan tetap dicatat tanpa alasan);
     input rusak/null tidak pernah melempar (fail-open).
   - Kontrak keamanan: hanya metadata routing — tanpa prompt, body, header,
     kredensial, id akun, atau string error mentah upstream.

2. `open-sse/utils/error.js`:
   - `sanitizeComboDiagnostics(d)` — proyeksi allowlist:
     `comboName` (≤128), `strategy` (≤64 atau null), `poolSize`, `attempted`,
     `attemptOrder[]` (`{ target, status }`, maks 64), `terminalReason`, dan
     `skippedTargets[]` (`{ reason, targets[] }`, hanya reason allowlist,
     maks 32 grup × 32 target, string dijepit + `sanitizeErrorMessage`).
   - `errorResponseWithComboDiagnostics(statusCode, message, diagnostics,
     extraHeaders, errorCode, piiUnmask)` — body error standar YurRouter
     (`buildSanitizedErrorBody`) ditambah field top-level `diagnostics`.
   - `attachComboDiagnostics(response, diagnostics)` — menempelkan `diagnostics`
     ke respons error JSON yang sudah ada (mis. respons anggota request-scoped /
     permanent / unavailable) tanpa mengubah status atau header, dan tanpa
     menyentuh respons 2xx / non-JSON.

3. `open-sse/services/combo.js` (`handleComboChat`):
   - Opsi baru `comboTraceId` (opsional; tanpa itu perilaku lama 100% sama).
   - Setiap target yang di-dispatch dicatat `dispatched` di trace; urutan
     percobaan + status HTTP masuk `attemptOrder`.
   - Semua jalur terminal error saat `comboTraceId` ada membawa `diagnostics`
     lewat `errorResponseWithComboDiagnostics` / `attachComboDiagnostics`:
     tidak ada fallback, latch no-replay, penolakan permanen, request-scoped,
     semua gagal (termasuk jalur `unavailableResponse` dengan retry-after).
   - `terminalReason`: `all_targets_skipped` bila nol target di-dispatch dan ada
     skip sebelum dispatch; selain itu `all_failed`, `no_fallback`,
     `no_replay`, `permanent_denied`, atau `request_scoped`.
   - `summarizeSkippedTargets` selalu disertakan, apa pun `terminalReason`-nya
     (kasus #22694), bukan hanya saat semua target di-skip.

4. `src/sse/handlers/chat.js`:
   - Cabang combo utama dan combo nested membuat `comboTraceId`, mencatat skip
     pra-dispatch: `masking_quarantine` (anggota dibuang `filterMaskedMembers`),
     `availability` (anggota dilewati `filterUnhealthyModels`), `key_rule`
     (anggota dibuang aturan key), lalu meneruskan `comboTraceId` ke
     `handleComboChat` (dan ke `attachComboDiagnostics` untuk jalur fusion yang
     gagal, supaya skip pra-dispatch tetap terlihat).
   - Bila SEMUA anggota terkarantina masking / terbuang aturan key, respons
     403 tetap sama (pesan + kode sama) tetapi body mendapat `diagnostics`
     dengan `terminalReason: "all_targets_skipped"` dan
     `skippedTargets` alasan terkait.

## Non-goal / di luar batch

- Tidak mengubah perilaku fail-open filter kesehatan (semua tidak sehat tetap
  mencoba semua anggota).
- Tidak menambah endpoint baru; diagnostik ikut body error yang sudah ada.
- Tidak mengubah status HTTP, kode error, atau pesan error yang sudah ada.
- Alasan skip baru di pipeline/circuit breaker (Fase 4) belum di-wire ke trace
  di batch ini; allowlist sudah menyediakan namanya.

## Skenario uji

- `COMBO_SKIP_REASONS` memuat alasan YurRouter dan OmniRoute yang dirujuk.
- `summarizeSkippedTargets` mengelompokkan per alasan; mengabaikan
  `dispatched`/`not_reached`; aman untuk trace null/tidak ada.
- `recordComboDecision` menolak alasan tak dikenal tanpa melempar dan tidak
  menyimpan string rahasia/stack trace di field alasan.
- `errorResponseWithComboDiagnostics` menghasilkan `diagnostics.skippedTargets`
  tersanitasi; tidak ada stack trace, kredensial, atau id koneksi; reason di
  luar allowlist dibuang; panjang/array dijepit.
- `attachComboDiagnostics` menempel tanpa mengubah status/header, tidak
  menyentuh respons 2xx.
- `handleComboChat` dengan `comboTraceId`: target skip `availability` tetap
  muncul di `diagnostics.skippedTargets` walaupun ada target yang di-dispatch
  dan gagal (bukan jalur `all_targets_skipped`), untuk terminal all-failed dan
  request-scoped/permanent.
- Route-level `handleChat`: combo dengan anggota yang dilewati `filterUnhealthyModels`
  lalu semua sisa gagal → body error memuat `diagnostics.skippedTargets`
  `[availability: ...]`; combo semua anggota masking palsu → 403 +
  `diagnostics` `all_targets_skipped` dengan reason `masking_quarantine`.
