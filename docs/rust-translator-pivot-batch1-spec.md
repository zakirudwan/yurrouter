# Spec batch translator pivot Rust #1 (18 Des 2026)

## Posisi + pilihan batch (jujur, parsial)
Sesudah executor batch #2 (7d08d577, switch hot path plan Rust di
belakang `YUR_NATIVE_EXECUTOR=1`, golden 224/224, bench native
masih lebih lambat), sisa translator adalah pivot request utuh.
Helper format (`formats/{claude,openai,gemini,responsesApi,
maxTokens}.js` + finishReason) sudah ter-port di
`rust/yur-native/src/translator.rs` dan ter-wire opt-in
`YUR_NATIVE_TRANSLATOR=1` untuk sebagian caller (adjustMaxTokens
dkk.), tapi fungsi pivot request-nya sendiri masih JS murni:
`openaiToClaudeRequest`, `openaiToGeminiRequest`/
`openaiToGeminiCLIRequest`, `openaiToAntigravityRequest`
(termasuk cabang Claude-nya lewat
`openaiToClaudeRequestForAntigravity`).

Batch ini mengambil tepat pivot request OpenAI -> Claude /
Gemini (+Gemini CLI envelope) / Antigravity itu, bukan response
pivot dan bukan pivot lain (kiro/cursor/ollama/commandcode/
vertex/responses/claude->openai/gemini->openai/antigravity->
openai tetap JS).

**Masuk batch ini**
1. Rust murni di `rust/yur-native/src/translator.rs` (reuse helper
   yang sudah ter-port: adjust_max_tokens,
   convert_open_ai_content_to_parts, extract_text_content,
   clean_json_schema_for_antigravity, normalize_gemini_contents,
   default_safety_settings, parse_json/stringify_json):
   - `openai_to_claude_request(model, body, stream, ceiling,
     system_prompt)` -> {result, toolNameMap pairs}
   - `openai_to_gemini_request(model, body, signature,
     cached_signatures)` (base; varian CLI = base + clean schema
     ulang, dibedakan flag `cli`)
   - `openai_to_antigravity_request(model, body, stream, ceiling,
     system_prompt, signature, cached_signatures, entropy)`:
     cabang Claude (model mengandung "claude", case-insensitive)
     lewat pivot Claude-for-Antigravity + wrap envelope Claude;
     cabang Gemini lewat base CLI + wrap envelope. Envelope
     Gemini CLI terdaftar (`openai:gemini-cli`) memakai fungsi
     yang sama dengan `antigravity=false`.
   Envelope JSON-string napi baru:
   `translatorOpenAiToClaudeRequest`,
   `translatorOpenAiToGeminiRequest`,
   `translatorOpenAiToAntigravityRequest` (yang terakhir juga
   melayani envelope gemini-cli via field `antigravity:false`).
2. Entropi/state tetap milik JS, dipasok eksplisit (pola executor
   golden): modelCeiling (`getCapabilitiesForModel(null,model)
   .maxOutput || undefined`), CLAUDE_SYSTEM_PROMPT, signature
   default (AG/Gemini-CLI), cached thought signature per
   tool-call id (`getGeminiThoughtSignatureSync`, di-resolve JS
   sebelum panggilan; sesi yang dipakai persis seperti jalur JS:
   gemini standar = credentials._clientSessionId, gemini-cli +
   antigravity-gemini = undefined karena JS tidak meneruskan
   credentials ke base, antigravity-claude =
   credentials._clientSessionId), dan untuk envelope:
   projectId/requestId/sessionId yang sudah di-resolve JS persis
   seperti `wrapInCloudCodeEnvelope*` (generateProjectId/
   randomUUID/deriveSessionId/toNumericSessionId/
   generateSessionId). Rust tidak membaca jam/acak/store.
   Konsekuensi: bila Rust gagal sesudah entropi di-resolve,
   fallback JS mengenerate entropi sendiri (requestId/projectId
   memang acak; deriveSessionId ter-cache jadi sama). Kelayakan
   input dicek SEBELUM entropi di-resolve supaya input tak layak
   tidak menimbulkan side-effect store sesi.
3. Switch hot path di fungsi pivot JS itu sendiri
   (`open-sse/translator/request/openai-to-claude.js`,
   `openai-to-gemini.js`): di belakang flag yang SUDAH ADA
   `YUR_NATIVE_TRANSLATOR=1` persis (default mati = JS persis,
   produksi tidak berubah). Wrapper `tryNativePivot*` di
   `src/lib/yur/translatorNative.js` mengembalikan null =
   fallback; fungsi JS asli tetap utuh sebagai fallback dan
   yang melayani semua bentuk di luar kontrak. `_toolNameMap`
   (Map JS) direkonstruksi wrapper dari pairs Rust dan ditempel
   sebagai kunci terakhir persis posisi JS.
4. Kontrak input ketat (semua -> fallback JS, bukan tebakan):
   model string, body objek polos aman-JSON ketat (tanpa
   undefined/fungsi/BigInt/NaN/Infinity/-0/lone-surrogate/
   getter/non-enumerable/symbol/frozen/sparse/aliasing — pola
   nativePlan executor batch #2), stream boolean/undefined.
   Bentuk yang JS tangani tapi JSON tidak selamat (mis.
   tool.function.name undefined -> toolName "undefined" hasil
   konkatenasi, content non-string non-array, part null) TIDAK
   ditebak Rust: Rust meniru semantik JS untuk nilai JSON yang
   ada (termasuk koersi String() di tempat JS mengkoersi), dan
   bentuk di luar itu jatuh ke fallback lewat kontrak input
   atau sinyal null dari Rust.
5. Golden differential lawan JS hidup: fixture
   `rust/yur-native/fixtures/translator-pivot-golden.json`
   di-generate `generate-pivot.mjs` yang menjalankan fungsi
   pivot JS asli (flag mati) atas korpus kasus per target
   (claude/gemini/gemini-cli/antigravity-gemini/
   antigravity-claude), entropi dinormalisasi tetap, hasil
   dibandingkan string JSON persis (urutan kunci ikut) di tes
   Rust `tests/pivot_golden.rs`. Jumlah kasus dikunci persis.
   Regenerasi deterministik (hash sama dua run).

**Tidak masuk batch ini (eksplisit, batch berikut)**
- Response pivot (claude/gemini/antigravity -> openai dkk.) dan
  request pivot lain (kiro/cursor/ollama/commandcode/vertex/
  responses, claude/gemini/antigravity -> openai).
- `translateRequest` di index.js (stripContentTypes,
  normalizeThinkingConfig, ensureToolCallIds,
  fixMissingToolResponses, captureThinking/applyThinking,
  prepareClaudeRequest, cloaking): tetap JS; batch ini hanya
  mengganti langkah pivot di dalamnya.
- Aktivasi produksi: flag default mati; menyalakan
  `YUR_NATIVE_TRANSLATOR=1` di pale-tide/hermes-orkut/HP adalah
  keputusan + tes tersendiri. Pale-tide tidak disentuh.
- Budget-per-key tidak dihidupkan; branding tetap; Keybit/
  xiangchipi/Kei mati tidak disentuh; tidak menyalin
  9router-rs; commit lokal saja (push/CI di luar).

## Klasifikasi kontrak (api-contract-testing)
Provider: fungsi pivot request terdaftar di translator registry
(`openai:claude`, `openai:gemini`, `openai:gemini-cli`,
`openai:antigravity`). Konsumen dikenal: `translateRequest`
(index.js) -> chatCore -> executor per format; pemanggil langsung
tes + imageProviders/antigravity sebatas yang memakai
translateRequest. Klasifikasi: **bukan perubahan wire**. Migrasi
pivot bertahap di belakang flag opt-in default-mati. Hasil pivot
(objek request: urutan kunci, nilai, `_toolNameMap` Map,
system/tools/cache_control, envelope project/model/userAgent/
requestId/request) harus persis JS untuk input dalam kontrak;
kombinasi lama (flag mati/addon hilang/input di luar kontrak/
Rust gagal) = JS utuh. Rollback = matikan
`YUR_NATIVE_TRANSLATOR`.
Perbedaan yang disengaja dan terlihat pemanggil: jalur native
tidak memutasi body pemanggil (JS pivot sendiri praktis tidak
memutasi body kecuali membaca; cleanJSONSchemaForAntigravity JS
memutasi skema hasil structuredClone / skema tools Claude hasil
pivot — bukan body pemanggil), dan identitas objek hasil adalah
objek baru hasil parse JSON (tool passthrough built-in Claude
yang di JS adalah referensi yang sama dengan body.tools[i] jadi
salinan di jalur native; tidak ada konsumen dikenal yang
bergantung pada identitas itu).

Matriks kontrak yang diuji:
- Golden per target lawan JS hidup (kasus valid, opsional/kosong,
  tool call/result, gambar/file/audio, response_format,
  tool_choice semua bentuk, system multi, merge role,
  cache_control, skema tools kotor, duplikat tool_call_id,
  reasoning_content, signature cache hit/miss, envelope
  dengan/tanpa tools/system, model claude vs gemini di
  antigravity, sampling gemini-4).
- Vitest hot-path: paritas flag mati vs nyala per target
  (saksi native benar-benar jalan), fallback terbukti (flag
  mati, addon hilang, input lone-surrogate/frozen/getter/
  aliasing/-0/undefined di body, model non-string), Map
  _toolNameMap utuh.
- Bench pivot JS vs native (opt-in; angka apa adanya, bukan
  klaim menang) body kecil dan besar.

Celah yang diketahui dan diterima di batch ini:
- Cached thought signature di-resolve JS per id sebelum pivot;
  store yang berubah di tengah pivot tidak mungkin (sinkron).
- Entropi envelope di-resolve sebelum Rust jalan; fallback
  sesudahnya mengenerate ulang (di atas).
- `getCapabilitiesForModel` tetap dipanggil JS per pivot Claude
  (sama seperti sekarang), Rust hanya menerima ceiling.

## Gate
- Tes Rust yur-native (unit lama + golden pivot baru) hijau;
  fmt/clippy untuk file yang disentuh sebatas tidak menambah
  pelanggaran baru (yur-native belum rustfmt-clean lama, tidak
  diformat massal — sama seperti batch executor).
- Vitest pivot baru + native-translator lama + tes translator
  terkait hijau.
- Review adversarial sendiri (kuota 15+15 tidak terpenuhi, satu
  agent): kasus tepi di atas adalah hasil review itu; temuan
  yang tidak bisa difix dicatat sebagai celah, bukan
  disembunyikan.
