# Spec batch executor/translator Rust #2 (18 Des 2026)

## Posisi + pilihan batch (jujur, parsial)
Sesudah batch #1 (1b7dcec3, golden plan 224/224), plan Rust sudah
terbukti lawan JS hidup tapi belum dipakai produksi: wrapper
`planExecutorRequest` tidak punya pemanggil hot path. Batch ini
mengambil switch yang batch #1 tunda secara eksplisit, bukan
translator pivot request OpenAI->Claude/Gemini: pivot itu unit
translator penuh per format (belum ada golden per format untuk
request pivot utuh), sedangkan plan executor sudah golden 224/224
sehingga switch-nya bisa dibuktikan execute-level lawan JS hidup
dalam satu batch. Pivot tetap batch berikut per format.

**Masuk batch ini**
1. Switch hot path: `BaseExecutor.execute` merencanakan tiap attempt
   (tiap urlIndex + tiap retry) lewat plan Rust di belakang
   `YUR_NATIVE_EXECUTOR=1` persis (opt-in, default mati = JS persis
   seperti sebelumnya). Yang diganti hanya perencanaan
   buildUrl -> transformRequest -> buildHeaders; retry config,
   `computeRetryDelay`, `shouldRetry`/fallback URL, connect timeout,
   abort, `proxyAwareFetch`, `directFetch`, `providerOverrides`,
   refresh kredensial (chatCore), long-decode dan prompt-rejection
   retry (wrapper Default/Antigravity `execute`) tetap JS utuh.
2. Pemecahan sirkular import: inti planner pindah dari
   `src/lib/yur/executorNative.js` ke
   `open-sse/executors/nativePlan.js` (tidak mengimpor
   `executors/index.js`); `base.js` mengimpor planner itu,
   `executorNative.js` menjadi adapter tipis dengan API ekspor yang
   sama (`planExecutorRequest`, `isExecutorNative`,
   `executorNativeLoadError`). Tanpa ini base -> executorNative ->
   index -> default/antigravity -> base adalah TDZ
   (`class X extends BaseExecutor` sebelum base selesai dievaluasi).
3. Kelayakan native = kelas persis, bukan nama provider:
   `DefaultExecutor`/`AntigravityExecutor` menandai instance hanya
   bila `new.target` adalah kelas itu sendiri. Subkelas spesialis
   yang mewarisi Default (azure, codebuddy-cn/intl, kimchi,
   minimax-code, ollama-local, opencode-go/zen, xiaomi-mimo/
   tokenplan) dan semua subkelas Base lain selalu fallback JS
   (metode mereka sendiri), flag tidak mengubah. Provider yang
   dipakai plan adalah `executor.provider` (kebenaran instance JS:
   alias agy tetap "antigravity", sama seperti `this.provider` di
   transform/buildHeaders JS), bukan string pemanggil.
4. Fallback JS terbukti + fail-open total: flag mati, addon/fungsi
   hilang, kelas tidak layak, input di luar kontrak plan, addon
   melempar, envelope rusak, ATAU envelope error apa pun (termasuk
   error yang dicerminkan Rust seperti accountId hilang, sinyal
   `yur-fallback:`/`nondeterministic`) -> plan JS hidup dijalankan
   sekali dengan urutan execute yang sama dan error JS-nya yang
   diteruskan. Ini menggeser keputusan batch #1 (error cerminan
   diteruskan sebagai throw): di hot path, fallback menghasilkan
   semantik JS persis termasuk mutasi-sebelum-throw, dan kegagalan
   Rust apa pun tidak pernah menggagalkan request yang JS bisa
   layani. Addon dimuat malas (lazy) hanya saat flag nyala, supaya
   import executor tidak memuat binary native saat opt-in mati.
5. Kontrak input diperketat dari batch #1 (semua -> fallback JS,
   bukan tebakan): string/kunci lone-surrogate (JSON.stringify
   meng-escape-nya, parser Rust menolak), angka -0, objek
   frozen/sealed/non-extensible, getter/setter, properti
   non-enumerable/symbol, array sparse/berproperti ekstra, dan
   referensi objek berulang (aliasing) di gabungan
   body+kredensial+config. Alasan: bentuk-bentuk itu tidak selamat
   melewati JSON tanpa berubah makna/mutasi/identitas, sedangkan JS
   hidup menanganinya dengan semantik aslinya.
6. Proyeksi kredensial: hanya field yang dibaca plan
   (apiKey/accessToken/projectId/email/connectionId/
   _clientSessionId/rawHeaders/runtimeTransport/
   providerSpecificData{baseUrl,accountId,apiType,deviceId,orgId})
   yang dikirim ke Rust, field undefined dibuang. Tanpa ini jalur
   native tidak pernah jalan di produksi: kredensial
   getProviderCredentials selalu membawa field undefined dan
   `_connection` utuh berreferensi bersarang bersama, yang ditolak
   kontrak JSON ketat di poin 5. Getter pada field yang diproyeksi
   -> fallback JS.
7. `_lastSessionId` Antigravity: jalur native mengisinya dari
   `result.body.request.sessionId` seperti transform JS (tidak ada
   pembaca produksi hari ini, tapi state instance tidak boleh
   berbeda diam-diam). Sesi nondeterministik dan functionCall tanpa
   thoughtSignature tetap fallback JS (store sesi/cache signature
   JS tidak ditiru Rust), sama seperti batch #1.

**Tidak masuk batch ini (eksplisit, batch berikut)**
- Translator pivot request/response penuh per format
  (openai<->claude/gemini/antigravity/responses).
- Executor spesialis di luar Default/Antigravity persis.
- Refresh kredensial OAuth, retry/fallback/computeRetryDelay,
  parseError, proxyFetch: tetap JS (memang pemiliknya di sana).
- Aktivasi produksi: flag default mati; menyalakan
  `YUR_NATIVE_EXECUTOR=1` di pale-tide/hermes-orkut/HP adalah
  keputusan + tes tersendiri. Pale-tide tidak disentuh.
- Budget-per-key tidak dihidupkan; branding tetap; Keybit/
  xiangchipi/Kei mati tidak disentuh; tidak menyalin 9router-rs;
  commit lokal saja (push/CI di luar).

## Klasifikasi kontrak (api-contract-testing)
Provider: `BaseExecutor.execute` (loop attempt) di atas
`DefaultExecutor`/`AntigravityExecutor`
(buildUrl/transformRequest/buildHeaders) + registry transport +
capabilities. Konsumen dikenal: chatCore (termasuk retry sesudah
refresh 401/403 dengan body yang sama), imageProviders/antigravity,
translator/send, quotaAutoPing, wrapper Default/Antigravity
(long-decode nextHop, prompt-rejection retry) yang memanggil
`super.execute` berulang.
Klasifikasi: **bukan perubahan wire**. Migrasi perencanaan bertahap
di belakang flag opt-in default-mati. Per attempt, URL, header
(urutan kunci + nilai undefined yang hilang di JSON), body terkirim
(string JSON persis), urutan/kelakuan retry-fallback, dan error yang
diteruskan harus persis JS. Kombinasi lama (flag mati/addon hilang/
kelas spesialis/input di luar kontrak) = JS utuh; kombinasi baru
hanya menjawab untuk kelas persis Default/Antigravity dengan input
aman-JSON ketat. Rollback = matikan `YUR_NATIVE_EXECUTOR`.
Perbedaan yang disengaja dan terlihat pemanggil: jalur native tidak
memutasi body/kredensial pemanggil (JS memutasi sebagian field,
mis. delete client_metadata/requestType); `transformedBody` hasil
tetap yang dikembalikan dan yang terkirim. WeakMap
renamedToolNames yang dikunci identitas body pemanggil tidak
terpengaruh (objek pemanggil tidak diganti).

Matriks kontrak yang diuji:
- Golden plan batch #1 tetap 224/224 (Rust tidak berubah di batch
  ini; bila Rust berubah, golden diregenerasi dari JS hidup).
- Execute-level differential flag mati vs nyala dengan fetch mock:
  paritas per format (openai/deepseek-reasoning/claude-oauth/
  anthropic-compatible/gemini/antigravity/agy), string body
  terkirim + header + url + transformedBody persis; saksi native
  benar-benar jalan = body pemanggil tidak dimutasi (cerebras
  client_metadata, antigravity requestType) + `_lastSessionId`.
- Attempt berulang: retry 502/network (forceFreshSocket),
  fallback URL 429 antigravity urlIndex 0->1 (plan dihitung ulang
  per attempt), abort diteruskan, providerOverrides menang,
  directFetch diteruskan, re-execute body sama sesudah kredensial
  berganti (pola refresh chatCore), long-decode gemini 2 hop,
  prompt-rejection antigravity retry dengan system dipindah.
- Fallback terbukti: flag mati, addon hilang (path env rusak),
  subkelas Default/Antigravity/Base dengan override sendiri,
  provider spesialis (codex), input lone-surrogate/frozen/getter/
  aliasing/-0/undefined/functionCall tanpa signature/sesi
  nondeterministik, error accountId hilang diteruskan dari JS.
- Bench plan JS vs native (opt-in; angka dilaporkan apa adanya,
  bukan klaim menang) untuk body kecil dan besar.

Celah yang diketahui dan diterima di batch ini:
- Mutasi-sebelum-throw dan mutasi body pemanggil berbeda di jalur
  native (di atas); tidak ada konsumen dikenal yang bergantung
  padanya selain yang sudah dicakup (renamedToolNames WeakMap,
  moveSystemInstructionToContents membaca body asal yang justru
  lebih utuh, long-decode membaca transformedBody).
- `AUTH_DESCRIPTORS` JS dibangun saat modul dimuat; mutasi registry
  auth/reasoningInject sesudah load tidak didukung (JS sendiri
  membaca deskriptor basi) — planner membaca registry hidup untuk
  dua field itu seperti batch #1.
- Identitas objek di dalam transformedBody (shared reference)
  tidak dipertahankan jalur native; input beraliasing jatuh ke JS,
  jadi ini hanya soal referensi yang dibuat transform sendiri.

## Gate
- Vitest baru execute-level + vitest native-executor batch #1 tetap
  hijau; tes executor terkait (base-executor-retry,
  gemini-long-decode, antigravity-prompt-rejection) tetap hijau.
- cargo test yur-executor (golden 224/224) bila Rust disentuh;
  fmt/clippy hanya untuk crate yang disentuh.
- Review adversarial sendiri (kuota 15+15 tidak terpenuhi, satu
  agent): kasus tepi di atas adalah hasil review itu; temuan yang
  tidak bisa difix dicatat sebagai celah, bukan disembunyikan.
