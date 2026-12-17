# Spec batch executor/translator Rust #1 (18 Des 2026)

## Posisi + pilihan batch (jujur, parsial)
Sesudah API batch #5 (e0a60577, golden 142/142), sisa besar tahap 4
adalah executor/translator penuh. Itu TIDAK selesai dalam satu batch:
`open-sse/executors/` saja 17.454 baris (40+ spesialis: cursor, kiro,
codex, bedrock, vertex, web executors, …) dan translator pivot
request/response antar-format (`open-sse/translator/{request,response}/`)
belum ter-port sebagai unit utuh. Batch ini mengambil irisan yang
sudah punya fondasi dan bisa dibuktikan penuh:

**Masuk batch ini**
1. `executor_plan` murni per format yang sudah ada di
   `rust/yur-executor` (DefaultExecutor untuk format OpenAI/Claude/
   Gemini + AntigravityExecutor, termasuk hook spesialis di dalamnya:
   codebuddy/kimi/minimax/muse/cline/kilocode, Nous attribution,
   json_schema fallback, stripUnsupportedParams github/opencode-go/
   groq/mistral/cerebras/nvidia/cloudflare/volcengine/openai,
   injectReasoningContent deepseek/kimi/minimax) — golden differential
   lawan JS hidup diperluas dari 106 kasus dengan kasus adversarial
   per format, semua divergensi yang ketemu difix di Rust (perilaku
   JS, bug termasuk, dicerminkan; bukan sebaliknya).
2. Flag + fallback nyata: `executorPlan` diekspos napi di yur-native
   (dependensi path ke yur-executor), wrapper
   `src/lib/yur/executorNative.js` opt-in `YUR_NATIVE_EXECUTOR=1`
   persis (default fallback JS hidup: buildUrl → transformRequest →
   buildHeaders executor asli), addon hilang/melempar/envelope rusak/
   input tidak aman-JSON → fallback. Wrapper memasok config registry,
   capabilities, dan entropy (uuid/waktu/host) yang sama bentuknya
   dengan fixture golden.

**Tidak masuk batch ini (eksplisit, batch berikut)**
- Switch hot path `BaseExecutor.execute` ke plan Rust. Alasan: execute
  juga pemilik retry/fallback URL/refresh kredensial/proxyFetch;
  mengganti perencanaan di dalamnya butuh spec sendiri (mutasi body
  in-place JS vs nilai baru Rust, `_lastSessionId` Antigravity,
  providerOverrides, long-decode, prompt-rejection retry). Sampai
  itu, flag hanya mengaktifkan wrapper; produksi tidak berubah.
- Executor spesialis di luar Default/Antigravity (cursor/kiro/codex/
  bedrock/vertex/github/opencode*/web/…): per spesialis batch sendiri
  dengan golden sendiri; wrapper menolak provider spesialis itu
  (fallback JS) — tidak menebak plan-nya.
- Translator pivot penuh request/response (openai↔claude/gemini/
  antigravity/responses): `translatorNative` yang sudah ter-wire
  hanya `adjustMaxTokens`; fungsi format lain sudah ter-port di
  yur-native tapi caller-nya belum dialihkan. Batch translator
  berikutnya per format. Yang tercakup di sini hanya potongan
  translator yang hidup di dalam transformRequest executor
  (paramSupport + reasoning injector + schema Antigravity/Gemini
  contents lewat jalur Antigravity).
- Refresh kredensial OAuth (jaringan), execute/retry, parseError:
  tetap JS.
- Budget-per-key tidak dihidupkan; branding tetap; Keybit/
  xiangchipi/Kei mati tidak disentuh; tidak menyalin 9router-rs;
  pale-tide tidak disentuh; commit lokal saja (push/CI di luar).

## Klasifikasi kontrak (api-contract-testing)
Provider: `DefaultExecutor`/`AntigravityExecutor`
(buildUrl/transformRequest/buildHeaders, urutan BaseExecutor.execute)
+ registry transport `PROVIDERS[provider]` + capabilities.
Konsumen dikenal: `BaseExecutor.execute` (satu-satunya pemanggil
produksi hari ini) dan wrapper baru batch ini.
Klasifikasi: **bukan perubahan wire**. Migrasi provider bertahap di
belakang flag opt-in default-mati: URL, header (termasuk urutan kunci
dan nilai `undefined` yang hilang di JSON), body hasil transform
(urutan kunci), dan pesan error harus persis JS. Kombinasi lama
(flag mati/addon hilang) = JS utuh; kombinasi baru hanya menjawab
bila input aman-JSON dan provider-nya Default/Antigravity.
Rollback = matikan `YUR_NATIVE_EXECUTOR`.

Matriks kontrak yang diuji golden (fixture dari JS hidup,
`fixtures/generate.mjs`, perbandingan string JSON persis):
- Valid per format + opsi kosong: tanpa kredensial (Bearer/x-api-key
  `undefined` hilang), stream/non-stream, body null/array/string/
  angka, messages bukan array, field ekstra tak dikenal.
- Tipe salah/aneh: kredensial non-string (angka/objek/array/bool),
  baseUrl non-string, header config non-string/non-objek, auth
  descriptor truthy-bukan-bool/split tanpa cabang, clientBeta
  non-string, tags duplikat objek, schema falsy, extra_body
  non-objek, accountId pola `$&`/`$$`, model non-ASCII (panic
  slice), angka header/token raksasa & sangat kecil (format
  `String(number)` JS: 1e21, 1e-7, 1e20).
- Error envelope: accountId hilang, baseUrl config hilang,
  transform yang melempar di JS (messages objek pada reasoning
  injector, baseUrl angka pada compat) — pesan error persis.
- Spesialis dalam Default: github (gpt-5.4 temperature, claude
  thinking kecuali opus/sonnet 4.6), opencode-go (deepseek
  response_format, muse-ember stop ±sufiks), minimax reasoningInject
  registry, kimi/cline/codebuddy/minimax hook, Nous URL ternormalisasi
  (dot-segment/port/uppercase host), anthropic-compatible resmi vs
  pihak ketiga (dual auth, strip beta/identity, baseUrl non-string).
- Antigravity: image suffix/aspect (0x0, raksasa, gcd), session dari
  semua sumber + tipe aneh, tools/schema cleaning lebih dalam
  (nama unicode/panjang >64, parameters falsy/non-objek, grup bukan
  objek), contents aneh (parts bukan array, part bukan objek),
  generationConfig non-objek, systemInstruction bentuk aneh,
  requestId pola IDE tidak valid, projectId hilang (generateProjectId
  nondeterministik → entropy), urlIndex negatif/raksasa.
- Gemini: model slash/unicode/spasi di URL, format gemini dengan
  urlSuffix, runtimeTransport menimpa, generationConfig passthrough.

Catatan nondeterminisme: uuid/Date.now/hostname/platform/versi app/
timezone/projectId acak ditangkap ke `input.entropy` fixture; Rust
murni fungsi fixture. Kasus yang entropinya tidak bisa ditangkap
persis (mis. generateProjectId tanpa projectId) hanya masuk bila
generator bisa menormalisasikannya ke entropy; kalau tidak, dicatat
sebagai celah, bukan ditebak.

## Flag + fallback (wrapper)
`planExecutorRequest({provider, model, stream, urlIndex, credentials,
body})` di `src/lib/yur/executorNative.js`:
- Provider spesialis (hasSpecializedExecutor selain antigravity/agy)
  → selalu fallback JS (executor aslinya), flag tidak mengubah.
- Flag mati / addon hilang / fungsi tidak ada / input tidak aman-JSON
  (undefined/fungsi/BigInt/sirkular/NaN) / addon melempar / envelope
  rusak → fallback JS hidup dengan urutan execute yang sama.
- Flag nyala + addon ada: config diambil dari registry hidup
  (field yang sama dengan fixture: format/baseUrl/baseUrls/urlSuffix/
  headers/auth/quirks/reasoningInject), capabilities dari
  getCapabilitiesForModel, entropy dari crypto.randomUUID/Date.now/
  os/process + timezone offset. Error plan Rust yang memang error JS
  (mis. accountId hilang) diteruskan sebagai throw dengan pesan sama,
  bukan ditelan jadi fallback yang akan throw juga — dibedakan lewat
  envelope `{error}` eksplisit vs kegagalan transport addon.
- Body/kredensial tidak dimutasi wrapper pada jalur native (clone
  JSON); jalur fallback memutasi seperti JS asli (kontrak lama).
  Pemanggil wajib memakai nilai kembalian `{url, headers, body}`.

## Gate
- Golden diperluas lulus penuh (angka persis dikunci di
  tests/golden.rs per format; fixture hilang/tertimpa tidak lolos
  diam-diam), regenerasi dari JS hidup deterministik selain versi
  app yang memang ditangkap entropy.
- cargo test yur-executor + yur-native, fmt + clippy -D warnings
  untuk crate yang disentuh, vitest wrapper baru (flag mati/nyala/
  addon hilang/spesialis fallback/paritas 4 format vs JS hidup).
- Review adversarial sendiri (kuota 15+15 tidak terpenuhi, satu
  agent): kasus tepi di atas adalah hasil review itu; temuan yang
  tidak bisa difix dicatat sebagai celah di laporan, bukan disembunyikan.
